// Everything the agent keeps on a machine, in one folder a person can find, back up or delete whole:
//   config.json   the machine's settings          tokens.json   hub tokens, where there is no Keychain
//   extension/    Chrome loads the extension here logs/         agent.log and two older ones
//   work/         the steps' working files        models/       the picture models (~600 MB)
// Hidden, like other tools' folders in the home folder; Chrome's "Load unpacked" picker reaches it with ⌘⇧G and the
// path the setup guide copies. CLOGO_HOME moves it (tests, a second agent on one machine).
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CLOGO_HOME = process.env.CLOGO_HOME ?? join(homedir(), '.clogo-crawler');
export const homePath = (...parts: string[]) => join(CLOGO_HOME, ...parts);
