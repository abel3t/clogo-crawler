// This local puzzle verifies screenshot coordinates and a real mouse drag without contacting a protected site.
export const CAPTCHA_FIXTURE = `<!doctype html><meta charset="utf-8"><title>Clogo — thử kéo chuột nội bộ</title>
<style>body{font:24px system-ui;background:#f5f3ed;color:#20362d;margin:60px}main{width:620px}#board{position:relative;height:220px;background:#d1e4da;border-radius:12px;margin:30px 0}#piece,#target{position:absolute;top:75px;width:60px;height:60px;border-radius:8px}#piece{left:30px;background:#237a50}#target{left:330px;border:3px dashed #20362d;box-sizing:border-box}#track{width:600px;height:60px;background:#d1d8d2;border-radius:30px}#handle{width:60px;height:60px;border-radius:50%;background:#237a50;color:white;display:grid;place-items:center;cursor:grab;touch-action:none;user-select:none}</style>
<main><h1>Thử điều khiển Chrome</h1><p>Đây là bài thử nội bộ, không phải CAPTCHA của website.</p><p id="instruction">Kéo nút tròn sang phải để ô xanh khớp khung nét đứt.</p><div id="board"><div id="target"></div><div id="piece"></div></div><div id="track"><div id="handle">→</div></div><p id="result">Chưa hoàn thành</p></main>
<script>
window.trialState='captcha';const handle=document.querySelector('#handle'),piece=document.querySelector('#piece');let start=null,delta=0;
handle.onpointerdown=e=>{start=e.clientX;handle.setPointerCapture(e.pointerId)};
handle.onpointermove=e=>{if(start===null)return;delta=Math.max(0,Math.min(540,e.clientX-start));handle.style.transform='translateX('+delta+'px)';piece.style.left=(30+delta)+'px'};
handle.onpointerup=()=>{if(start===null)return;start=null;if(Math.abs(delta-300)<=12){window.trialState='ready';document.querySelector('#result').textContent='Đã hoàn thành — kéo chuột đúng';handle.style.background='#17633b'}else{delta=0;handle.style.transform='';piece.style.left='30px'}};
</script>`;
