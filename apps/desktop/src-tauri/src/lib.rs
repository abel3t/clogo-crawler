// The desktop shell: a window for the screens, and the agent service (apps/agent/src/service.ts, Node) started with
// the app, given a fresh token only this window knows, and stopped with it. The service does the work; the screens
// talk to it on 127.0.0.1 (src/api.ts).
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_updater::{Update, UpdaterExt};

const UI_PORT: u16 = 47824;

struct Service {
    token: String,
    child: Mutex<Option<Child>>,
    error: Mutex<Option<String>>,
}

#[derive(serde::Serialize)]
struct Info {
    port: u16,
    token: String,
    error: Option<String>,
}

// The Node the service needs at least (the bundle targets it).
const NODE_MIN: u32 = 22;

// Where the agent's code is and how to run it. A built app carries the service as one file in its resources
// (apps/agent/scripts/bundle.mjs: Contents/Resources/agent/dist/agent.mjs); a development build runs the sources in
// the repository with tsx. CLOGO_AGENT_DIR points a development build elsewhere.
fn agent_command() -> (PathBuf, Vec<String>) {
    if cfg!(debug_assertions) {
        let dir = std::env::var("CLOGO_AGENT_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../agent"));
        let args = ["--no-warnings", "--import", "tsx", "src/service.ts"];
        return (dir, args.iter().map(|a| a.to_string()).collect());
    }
    // Contents/MacOS/<binary> → Contents/Resources/agent
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe
        .parent()
        .and_then(|p| p.parent())
        .map(|c| c.join("Resources/agent"))
        .unwrap_or_default();
    (dir, vec!["--no-warnings".into(), "dist/agent.mjs".into()])
}

// The machine's own Node (the app does not carry one). A Mac app started from Finder does not get the shell's PATH,
// and nvm/fnm set it up in .zshrc, so an interactive login shell is asked; then the usual places.
fn find_node() -> Option<String> {
    if let Ok(path) = std::env::var("CLOGO_NODE") {
        return Some(path);
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    if let Ok(out) = Command::new(shell).args(["-ilc", "command -v node"]).stdin(Stdio::null()).output() {
        // An rc file may print its own lines first: the path is the last one.
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        if let Some(found) = text.lines().rev().map(str::trim).find(|l| l.starts_with('/')) {
            return Some(found.to_string());
        }
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let mut places = vec![
        "/opt/homebrew/bin/node".to_string(),
        "/usr/local/bin/node".to_string(),
        format!("{home}/.volta/bin/node"),
    ];
    // nvm's newest version.
    if let Ok(dirs) = std::fs::read_dir(format!("{home}/.nvm/versions/node")) {
        let mut found: Vec<PathBuf> = dirs.flatten().map(|d| d.path().join("bin/node")).collect();
        found.sort();
        places.extend(found.into_iter().rev().map(|p| p.display().to_string()));
    }
    places.into_iter().find(|p| std::path::Path::new(p).exists())
}

// The shell's PATH, for what the service runs besides Node (npm, codex, claude): a Mac app started from Finder gets
// only /usr/bin:/bin.
fn login_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let out = Command::new(shell).args(["-ilc", "printf '%s' \"$PATH\""]).stdin(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    text.lines().last().map(str::trim).filter(|l| l.starts_with('/')).map(str::to_string)
}

// The major version of a Node, from `node -v` ("v22.22.0" → 22).
fn node_major(node: &str) -> Option<u32> {
    let out = Command::new(node).arg("-v").output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.trim().trim_start_matches('v').split('.').next()?.parse().ok()
}

// Errors the screens know: NODE_MISSING, NODE_OLD:<version> (they tell the person to install Node); anything else is
// shown as it is.
fn spawn_service(token: &str) -> Result<Child, String> {
    let node = find_node().ok_or_else(|| "NODE_MISSING".to_string())?;
    match node_major(&node) {
        None => return Err("NODE_MISSING".into()),
        Some(v) if v < NODE_MIN => return Err(format!("NODE_OLD:{v}")),
        _ => {}
    }
    let (dir, args) = agent_command();
    // Node's own folder first: npm next to it is the one that matches it.
    let node_dir = std::path::Path::new(&node).parent().map(|p| p.display().to_string()).unwrap_or_default();
    let path = login_path().or_else(|| std::env::var("PATH").ok()).unwrap_or_default();
    Command::new(&node)
        .args(&args)
        .current_dir(&dir)
        .env("CLOGO_UI_TOKEN", token)
        .env("PATH", format!("{node_dir}:{path}"))
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("không chạy được agent ({}): {e}", dir.display()))
}

// Asks the service to stop (it lets running tasks end for a few seconds), rather than killing it outright.
fn stop_service(child: &mut Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill").args(["-TERM", &child.id().to_string()]).status();
        for _ in 0..60 {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    let _ = child.kill();
}

#[tauri::command]
fn service_info(service: State<Service>) -> Info {
    Info {
        port: UI_PORT,
        token: service.token.clone(),
        error: service.error.lock().unwrap().clone(),
    }
}

#[tauri::command]
fn service_restart(service: State<Service>) -> Result<(), String> {
    let mut child = service.child.lock().unwrap();
    if let Some(c) = child.as_mut() {
        stop_service(c);
    }
    let started = spawn_service(&service.token);
    *service.error.lock().unwrap() = started.as_ref().err().cloned();
    *child = started.ok();
    Ok(())
}

// --- updating itself ------------------------------------------------------------------------------------------------
//
// The hub this machine is connected to hands out the app's releases (apps/hub /agent/app/latest, connected agents
// only; apps/desktop/scripts/release.mjs puts them there). The screens ask now and then (update_check, with the hub and
// token the service gives them); a newer release is downloaded at once and its signature checked against the public key
// in tauri.conf.json, then installed when no task runs (update_install) and the app opens again on it.

// A downloaded release waiting to be installed.
#[derive(Default)]
struct Pending(Mutex<Option<(Update, Vec<u8>)>>);

#[derive(serde::Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

#[tauri::command]
async fn update_check(app: AppHandle, hub: String, token: String) -> Result<Option<UpdateInfo>, String> {
    // A development build is not an installed app: nothing to replace.
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let pending = app.state::<Pending>();
    let endpoint = format!("{}/agent/app/latest", hub.trim_end_matches('/'));
    let url = endpoint.parse().map_err(|e| format!("địa chỉ hub không hợp lệ: {e}"))?;
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .and_then(|b| b.header("Authorization", format!("Bearer {token}")))
        .map(|b| b.timeout(std::time::Duration::from_secs(300)))
        .and_then(|b| b.build())
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let Some(update) = update else { return Ok(None) };
    let info = UpdateInfo { version: update.version.clone(), notes: update.body.clone() };
    let have = pending.0.lock().unwrap().as_ref().map(|(u, _)| u.version.clone());
    if have.as_deref() != Some(update.version.as_str()) {
        let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
        *pending.0.lock().unwrap() = Some((update, bytes));
    }
    Ok(Some(info))
}

// Stops the service (what runs is handed back to the hub, and it takes work again when the app opens), puts the new
// app in place of this one, and opens it.
#[tauri::command]
fn update_install(app: AppHandle, service: State<Service>, pending: State<Pending>) -> Result<(), String> {
    let Some((update, bytes)) = pending.0.lock().unwrap().take() else {
        return Err("chưa tải xong bản mới".into());
    };
    if let Some(child) = service.child.lock().unwrap().as_mut() {
        stop_service(child);
    }
    if let Err(e) = update.install(bytes) {
        // Not installed: the service comes back as it was.
        let started = spawn_service(&service.token);
        *service.error.lock().unwrap() = started.as_ref().err().cloned();
        *service.child.lock().unwrap() = started.ok();
        return Err(e.to_string());
    }
    app.restart();
}

// The app opening when the person logs in to this machine (a Launch Agent on macOS), so a machine that restarts takes
// work again without anyone opening it (the service takes work again on its own if it was when the app closed).
#[tauri::command]
fn login_item_get(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn login_item_set(app: AppHandle, on: bool) -> Result<bool, String> {
    let launch = app.autolaunch();
    if on { launch.enable() } else { launch.disable() }.map_err(|e| e.to_string())?;
    launch.is_enabled().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let token = uuid::Uuid::new_v4().simple().to_string() + &uuid::Uuid::new_v4().simple().to_string();
    let started = spawn_service(&token);
    let service = Service {
        token,
        error: Mutex::new(started.as_ref().err().cloned()),
        child: Mutex::new(started.ok()),
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        // Tells the person when the crawl needs them (a captcha, a TikTok sign-in) while the window is not in view.
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(service)
        .manage(Pending::default())
        .invoke_handler(tauri::generate_handler![
            service_info,
            service_restart,
            login_item_get,
            login_item_set,
            update_check,
            update_install
        ])
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(child) = app.state::<Service>().child.lock().unwrap().as_mut() {
                    stop_service(child);
                }
            }
        });
}
