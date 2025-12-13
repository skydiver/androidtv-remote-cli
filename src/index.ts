import packageInfo from '../package.json' with { type: 'json' };

import { isDebugMode, setDebugMode } from './debug';
import { AndroidRemote } from './lib/androidtv-remote';
import settings, { getSetting, setSetting } from './settings';
import { abortSetup, ensureHost } from './setup';
import DpadModeController from './ui/dpad-mode';
import HelpScreenController from './ui/help';
import MenuUI, { type MenuAction, type MenuItem } from './ui/menu';
import { exitCommand, homeCommand, muteCommand, powerCommand } from './ui/menu-commands';

/*****************************************************************************
 * Handle CLI arguments that short-circuit the app
 ****************************************************************************/
const cliArgs = process.argv.slice(2);
const primaryCommand = cliArgs[0];

if (primaryCommand === '--help' || primaryCommand === '-h') {
  const version = typeof packageInfo.version === 'string' ? packageInfo.version : 'unknown';
  console.log(`Android TV Remote CLI v${version}

No ADB required - connects directly to your TV over the network.

Usage: tvrc [command] [flags]

Commands:
  (none)        Start interactive menu
  dpad          Jump directly to D-pad controls
  config        Print config file path and exit

Flags:
  -h, --help    Show this help message
`);
  process.exit(0);
}

if (primaryCommand === 'config') {
  const lines = [
    'Android TV Remote CLI Configuration',
    '',
    `📁 Config file path: ${settings.path}`,
    '',
    '🧹 Delete this file to reset pairing.',
  ];

  const contentWidth = Math.max(...lines.map((line) => line.length));
  const horizontal = '─'.repeat(contentWidth + 2);
  const buildLine = (text: string) => {
    const padded = text.padEnd(contentWidth, ' ');
    return `│ ${padded} │`;
  };

  const frame = [
    `┌${horizontal}┐`,
    buildLine(lines[0]),
    `├${horizontal}┤`,
    ...lines.slice(1).map((line) => buildLine(line)),
    `└${horizontal}┘`,
  ];

  console.log(frame.join('\n'));
  process.exit(0);
}

/*****************************************************************************
 * Check if Android TV host is set up
 ****************************************************************************/
const host = await ensureHost().catch(abortSetup);

/*****************************************************************************
 * Options for the connection
 ****************************************************************************/
const options = {
  pairing_port: 6467,
  remote_port: 6466,
  name: 'androidtv-remote',
  cert: getSetting('cert'),
};

/*****************************************************************************
 * Create the AndroidRemote instance
 ****************************************************************************/
const androidRemote = new AndroidRemote(host, options);

type PendingMode = 'dpad' | 'help' | null;

let pendingMode: PendingMode = primaryCommand === 'dpad' ? 'dpad' : null;

const menuItems: MenuItem[] = [
  { label: '🎮  D-pad Controls', action: 'dpad', shortcut: 'd' },
  { label: '🏠  Home', action: 'home', shortcut: 'h' },
  { label: '🔇  Mute', action: 'mute', shortcut: 'm' },
  { label: '🔌  Power', action: 'power', shortcut: 'p' },
  { label: '🐞  Debug', action: 'debug', shortcut: 'g' },
  { label: 'ℹ️  Help', action: 'help', shortcut: 'i' },
  { label: '🚪  Exit', action: 'exit', shortcut: 'e' },
];

let shuttingDown = false;
const appVersion = typeof packageInfo.version === 'string' ? packageInfo.version : 'unknown';

const menu = new MenuUI({
  items: menuItems,
  onAction: handleMenuAction,
});

let dpadMode: DpadModeController | null = null;
let helpScreen: HelpScreenController | null = null;
let lastStatusBase = 'Select an option';

function formatStatus(message: string): string {
  lastStatusBase = message;
  menu.setDebugStatus(`Debug: ${isDebugMode() ? 'On' : 'Off'}`);
  return lastStatusBase;
}

function toggleDebugMode(): string {
  const next = !isDebugMode();
  setDebugMode(next);
  return formatStatus(`Debug ${next ? 'enabled' : 'disabled'}.`);
}

function exitApp() {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  dpadMode?.exit(false);
  helpScreen?.exit(false);
  menu.stop();
  androidRemote.stop();
  process.exit(0);
}

dpadMode = new DpadModeController({
  remote: androidRemote,
  menu,
  exitApp,
  formatStatus,
});

helpScreen = new HelpScreenController({
  menu,
  exitApp,
  formatStatus,
  appVersion,
});

setDebugMode(false);

async function handleMenuAction(action: MenuAction): Promise<string | void> {
  switch (action) {
    case 'exit':
      exitCommand(menu, exitApp);
      return;
    case 'mute':
      return formatStatus(muteCommand(androidRemote));
    case 'power':
      return formatStatus(powerCommand(androidRemote));
    case 'home':
      return formatStatus(homeCommand(androidRemote));
    case 'debug':
      return toggleDebugMode();
    case 'dpad':
      dpadMode?.start();
      return;
    case 'help':
      helpScreen?.start();
      return;
    default:
      return;
  }
}

/*****************************************************************************
 * Device connection is ready
 ****************************************************************************/
androidRemote.on('ready', async () => {
  const cert = androidRemote.getCertificate();
  setSetting('cert', cert);

  if (!shuttingDown) {
    menu.setStatus(formatStatus('Connected to device.'));
    if (pendingMode === 'dpad') {
      pendingMode = null;
      dpadMode?.start();
    } else if (pendingMode === 'help') {
      pendingMode = null;
      helpScreen?.start();
    } else if (!dpadMode?.isActive() && !helpScreen?.isActive()) {
      menu.start();
    }
  }
});

androidRemote.on('volume', (volumeInfo: { playerModel?: string } | undefined) => {
  if (!volumeInfo?.playerModel) {
    return;
  }

  dpadMode?.setHeaderLabel(volumeInfo.playerModel);
  menu.setHeaderLabel(volumeInfo.playerModel);
});

/*****************************************************************************
 * Handle Pairing
 ****************************************************************************/
androidRemote.on('secret', () => {
  void (async () => {
    if (shuttingDown) {
      return;
    }

    const wasRunning = menu.isRunning();
    const wasInDpadMode = dpadMode?.isActive() ?? false;
    const wasInHelpMode = helpScreen?.isActive() ?? false;

    menu.setStatus(formatStatus('Pairing required. Enter the code to continue.'));
    if (dpadMode?.isActive()) {
      dpadMode.exit(false);
    }
    if (helpScreen?.isActive()) {
      helpScreen.exit(false);
    }
    menu.stop();
    if (pendingMode === null) {
      if (wasInDpadMode) {
        pendingMode = 'dpad';
      } else if (wasInHelpMode) {
        pendingMode = 'help';
      }
    }

    try {
      const code = await menu.promptPairingCode();
      androidRemote.sendCode(code.trim());

      if (!shuttingDown) {
        menu.setStatus(formatStatus('Pairing code sent. Waiting for device...'));
        if (pendingMode === null && (wasRunning || wasInDpadMode || wasInHelpMode)) {
          menu.start();
        }
      }
    } catch (_error) {
      if (!shuttingDown) {
        menu.setStatus(formatStatus('Pairing cancelled.'));
        exitApp();
      }
    }
  })();
});

/*****************************************************************************
 * Listen for errors
 ****************************************************************************/
androidRemote.on('error', (error: string) => {
  menu.setStatus(formatStatus(`Error: ${error}`));
});

process.on('SIGINT', exitApp);
process.on('SIGTERM', exitApp);
process.on('exit', () => {
  dpadMode?.exit(false);
  helpScreen?.exit(false);
  menu.stop();

  if (!shuttingDown) {
    shuttingDown = true;
    androidRemote.stop();
  }
});

/*****************************************************************************
 * Start the connection to the device
 ****************************************************************************/
await androidRemote.start();
