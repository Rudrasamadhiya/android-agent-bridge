// MCP server: the phone as tools for AI agents. Actions return the updated
// element list (cheap text) so the agent only asks for a screenshot when it
// needs to see pixels.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createRequire } from 'node:module';
import { Bridge } from './bridge.mjs';
import { registerPrompts } from './prompts.mjs';

const { version: VERSION } = createRequire(import.meta.url)('../package.json');
const log = (...a) => process.stderr.write('[android-agent-bridge] ' + a.join(' ') + '\n');

const TARGET_HELP = 'What to act on, in order of reliability: an element number from the latest phone_elements/phone_screen list ("12"; numbers change whenever the screen changes), visible text or label ("Sign in"; text missing from the element list is found by on-screen OCR), a grid cell from phone_screen mode "grid" ("C7"), or screen pixels "x,y" ("540,1200")';
const AFTER_HELP = 'Return the updated element list after the action (default true). Set false to save tokens when you will look at the screen anyway.';
const SETTLE_HELP = 'Max milliseconds to wait for the screen to stop changing before reading it back (default 2500). Raise it for slow apps.';
const after = {
  after: z.boolean().optional().describe(AFTER_HELP),
  settle: z.number().int().min(0).optional().describe(SETTLE_HELP),
};
const RETURNS_OUTLINE = 'Returns a one-line confirmation followed by the updated numbered element list (unless after=false).';
const RETURNS_OPENED = 'Returns a one-line confirmation followed by the numbered element list of the page that opened, so you can act on it right away.';

// MCP tool annotations: tell clients what a tool does to the world.
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const act = (o = {}) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, ...o });

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const json = (r) => text(JSON.stringify(r, null, 1));
const fail = (err) => ({ content: [{ type: 'text', text: 'Error: ' + (err?.message || String(err)) }], isError: true });
const wrap = (fn) => async (args) => { try { return await fn(args || {}); } catch (err) { return fail(err); } };

function actionResult(r, done) {
  const parts = [done + (r.via === 'adb' ? ' (through adb)' : '')];
  if (r.outline) parts.push(r.outline);
  return text(parts.join('\n\n'));
}

export function registerTools(server, bridge) {
  // ---------- connection and reading the screen ----------
  server.registerTool('phone_status', {
    title: 'Phone connection status',
    description: 'Check whether an Android phone is connected and what it supports. Call this first in every session. '
      + 'Returns one line per phone: model, Android version and API level, screen size, connection (Wi-Fi or USB), whether coordinate gestures work and how screenshots are taken; the active phone is marked with *. '
      + 'If no phone is connected it returns pairing instructions and a QR code to show the user instead of failing. Read-only: changes nothing on the phone. '
      + 'For battery and the app in front use phone_device_info; for granted permissions use phone_permissions.',
    inputSchema: {},
    annotations: READ,
  }, wrap(async () => {
    const s = await bridge.run('status');
    if (!s.phones.length) {
      const p = await bridge.run('pair');
      return text(`No phone connected.\nAsk the user to open ${p.page} on this computer and scan the QR code with the Agent Bridge app (same Wi-Fi), or to plug the phone in and run \`npx android-agent-bridge usb\`.\n\n${p.qr}`);
    }
    return text(s.phones.map((p) => `${p.current ? '* ' : '  '}${p.manufacturer} ${p.model} — Android ${p.release} (API ${p.sdk}), ${p.screenW}x${p.screenH}, via ${p.via}; gestures: ${p.gestures ? 'yes' : 'element taps only (USB adds coordinate taps)'}; screenshots: ${p.screenshot}`).join('\n'));
  }));

  server.registerTool('phone_screen', {
    title: 'Screenshot with numbered elements',
    description: 'Take a screenshot of the phone. Returns a JPEG image plus the numbered element list as text. '
      + 'Use it when you need pixels: images, icons without labels, games, maps, or checking layout. For plain reading and acting, phone_elements is much cheaper (no image tokens). '
      + 'Modes: "marks" (default) boxes and numbers every tappable element; "grid" overlays lettered cells (A1 = top-left) so you can tap spots that are not elements; "both" draws both; "plain" is the raw screenshot. '
      + 'Read-only. Apps that block capture (banking, streaming) come back black, but the element list still works.',
    inputSchema: {
      mode: z.enum(['marks', 'grid', 'both', 'plain']).optional().describe('Overlay to draw: "marks" (default) numbered element boxes, "grid" lettered cells for phone_tap targets like "C7", "both", or "plain".'),
      cols: z.number().int().min(4).max(30).optional().describe('Grid columns when mode is "grid" or "both" (default 12; rows follow the screen shape). More columns give finer cells.'),
      maxSide: z.number().int().positive().optional().describe('Longest image side in pixels (default 1280). Lower it to save tokens.'),
    },
    annotations: READ,
  }, wrap(async (a) => {
    const r = await bridge.run('screen', a, 30000);
    const content = [];
    if (r.image) content.push({ type: 'image', data: r.image, mimeType: r.mime || 'image/jpeg' });
    content.push({ type: 'text', text: [r.note || (r.captureError ? 'No screenshot: ' + r.captureError : ''), r.outline].filter(Boolean).join('\n\n') });
    return { content };
  }));

  server.registerTool('phone_elements', {
    title: 'List on-screen elements',
    description: 'Read what is on screen as text: a numbered list of tappable elements, input fields (with their current value), labels and text, each with its position "@x,y". '
      + 'This is the cheapest way to look at the phone; use the numbers as targets for phone_tap, phone_type, phone_scroll and phone_swipe. Numbers are only valid until the screen changes. '
      + 'Read-only. If something you can see in a screenshot is missing here, the app hides it from accessibility: use phone_ocr, or phone_tap with its text.',
    inputSchema: { all: z.boolean().optional().describe('Also list elements covered by a dialog, sheet or keyboard on top (default false). Useful for debugging, not for tapping.') },
    annotations: READ,
  }, wrap(async (a) => text((await bridge.run('elements', { all: !!a.all })).outline)));

  server.registerTool('phone_ocr', {
    title: 'Read screen text by OCR',
    description: 'Read the text drawn on the screen with on-device OCR (no network). Returns each text line with its position "@x,y". '
      + 'Use only when phone_elements misses something you can see: games, canvases, and apps that hide tab bars or custom buttons from accessibility. It is slower (a few seconds) than phone_elements. '
      + 'Read-only. You rarely need to call it before tapping: phone_tap with visible text falls back to OCR automatically.',
    inputSchema: {},
    annotations: READ,
  }, wrap(async () => text((await bridge.run('ocr', {}, 45000)).outline)));

  // ---------- acting on the screen ----------
  server.registerTool('phone_tap', {
    title: 'Tap or long-press',
    description: 'Tap, or long-press, one element or point on the phone, exactly like a finger. '
      + 'A tap triggers whatever that control does in the app (it can send, buy, post or delete), so ask the user before tapping anything irreversible. '
      + 'Coordinate and grid targets need Android 7+ or a USB connection; element numbers and text work everywhere. '
      + 'For drags use phone_swipe; to move a list use phone_scroll. ' + RETURNS_OUTLINE,
    inputSchema: {
      target: z.string().describe(TARGET_HELP),
      long: z.boolean().optional().describe('Long-press (about 0.6 s) instead of a tap, e.g. to open context menus (default false).'),
      ...after,
    },
    annotations: act({ destructiveHint: true }),
  }, wrap(async (a) => {
    const r = await bridge.run('tap', a);
    return actionResult(r, `${a.long ? 'Long-pressed' : 'Tapped'} ${a.target} at ${r.x},${r.y}${r.via === 'ocr' ? ` (found "${r.matched}" by reading the screen, it is not in the element list)` : ''}`);
  }));

  server.registerTool('phone_type', {
    title: 'Type text into a field',
    description: 'Put text into an input field directly (no on-screen keyboard tapping). '
      + 'With target it focuses that field first; without target it types into the focused field. By default the field\'s existing text is replaced; append=true keeps it. '
      + 'submit=true then presses Enter/Search/Send, which may send a message or submit a form, so ask the user first when that is irreversible. '
      + 'Never use it for passwords or card numbers: ask the user to type those on the phone. ' + RETURNS_OUTLINE,
    inputSchema: {
      text: z.string().describe('The text to enter, exactly as it should appear.'),
      target: z.string().optional().describe('Field to type into (default: the focused field). ' + TARGET_HELP),
      append: z.boolean().optional().describe('Keep the field\'s current text and add to the end (default false: replace it).'),
      submit: z.boolean().optional().describe('Press Enter/Search/Send after typing (default false).'),
      ...after,
    },
    annotations: act({ destructiveHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('type', a), `Typed "${a.text}"${a.submit ? ' and submitted' : ''}`)));

  server.registerTool('phone_scroll', {
    title: 'Scroll',
    description: 'Scroll the screen, or one scrollable element, to bring more content into view. direction names where the new content comes from: "down" reveals what is below (like swiping up with a finger). '
      + 'Use it to find items in lists and long pages; for sliders, swipe-to-dismiss and custom gestures use phone_swipe. Only moves the view, changes no data. ' + RETURNS_OUTLINE,
    inputSchema: {
      direction: z.enum(['up', 'down', 'left', 'right']).describe('Where to reveal content: "down" shows what is below, "up" what is above, "left"/"right" for carousels and tabs.'),
      target: z.string().optional().describe('Scrollable element to scroll (default: the largest scrollable area). ' + TARGET_HELP),
      amount: z.number().min(0.1).max(1).optional().describe('How far, as a fraction of the area\'s size (default 0.6).'),
      ...after,
    },
    annotations: act(),
  }, wrap(async (a) => actionResult(await bridge.run('scroll', a), `Scrolled ${a.direction}`)));

  server.registerTool('phone_swipe', {
    title: 'Swipe / drag',
    description: 'Drag a finger from one point to another: sliders, swipe-to-dismiss, pull-to-refresh, page swipes and custom gestures. '
      + 'from and to take the same targets as phone_tap. Needs Android 7+ or USB. Swiping a row away can archive or delete it in some apps, so check first. '
      + 'To simply move a list, phone_scroll is easier. ' + RETURNS_OUTLINE,
    inputSchema: {
      from: z.string().describe('Start point. ' + TARGET_HELP),
      to: z.string().describe('End point, same formats as from.'),
      ms: z.number().int().positive().optional().describe('Gesture duration in milliseconds (default 300). Longer is a slow drag, shorter a fling.'),
      ...after,
    },
    annotations: act({ destructiveHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('swipe', a), `Swiped ${a.from} → ${a.to}`)));

  server.registerTool('phone_key', {
    title: 'Press a system key',
    description: 'Press a system button: "back" (previous screen or close a dialog), "home" (go to the launcher; apps keep running), "recents" (app switcher), "notifications" and "quick_settings" (pull down the shade), "enter" (submit the focused field), "lock" (turn the screen off and lock; Android 9+, and only the user can unlock a PIN), "power_dialog" (show the power menu; nothing is switched off). '
      + 'None of these delete data. After "home", Android delays app launches for about 5 seconds. ' + RETURNS_OUTLINE,
    inputSchema: {
      key: z.enum(['back', 'home', 'recents', 'notifications', 'quick_settings', 'enter', 'lock', 'power_dialog']).describe('Which key to press.'),
      ...after,
    },
    annotations: act(),
  }, wrap(async (a) => actionResult(await bridge.run('key', a), `Pressed ${a.key}`)));

  // ---------- apps ----------
  server.registerTool('phone_open_app', {
    title: 'Open an app',
    description: 'Launch an installed app by its name ("WhatsApp": exact label first, then partial label or package match) or package ("com.whatsapp") and wait for it to open. If it is already running it comes to the front where it was. '
      + 'With store=true, an app that is not installed opens on its Play Store page instead; nothing is ever installed automatically. Use phone_apps to see what is installed. '
      + 'Returns the app label and package plus the updated element list.',
    inputSchema: {
      name: z.string().describe('App name as shown on the phone ("YouTube") or exact package name ("com.google.android.youtube").'),
      store: z.boolean().optional().describe('If the app is not installed, open its Play Store page instead of failing (default false).'),
      settle: z.number().int().min(0).optional().describe('Max milliseconds to wait for the app to finish opening (default 5000).'),
      after: z.boolean().optional().describe(AFTER_HELP),
    },
    annotations: act(),
  }, wrap(async (a) => {
    const r = await bridge.run('open_app', { ...a, settle: a.settle ?? 5000 });
    return actionResult(r, r.installed === false ? `${a.name} is not installed; opened the Play Store` : `Opened ${r.label} (${r.package})`);
  }));

  server.registerTool('phone_apps', {
    title: 'List installed apps',
    description: 'List the apps installed on the phone that have a launcher icon, one per line as "Label — package". '
      + 'Use it to find the exact name or package for phone_open_app, phone_stop_app or phone_settings app=; you do not need it before phone_open_app when you know the app\'s name. Read-only; system services without a launcher icon are not listed.',
    inputSchema: { filter: z.string().optional().describe('Case-insensitive substring; only apps whose label or package contains it are listed (default: all).') },
    annotations: READ,
  }, wrap(async (a) => {
    const r = await bridge.run('apps', a);
    return text(r.apps.map((x) => `${x.label} — ${x.package}`).join('\n') || 'No apps match.');
  }));

  server.registerTool('phone_stop_app', {
    title: 'Force-stop an app',
    description: 'Force-stop an app by package name, like Settings → App info → Force stop. Use it to restart a frozen app or reset it to a clean launch. '
      + 'Destructive: unsaved work, drafts in memory and running playback in that app are lost. Needs the phone connected over USB (adb). Returns JSON {stopped: package}.',
    inputSchema: { package: z.string().describe('Exact package name, e.g. "com.example.app" (see phone_apps).') },
    annotations: act({ destructiveHint: true, idempotentHint: true }),
  }, wrap(async (a) => json(await bridge.run('force_stop', { package: a.package }))));

  server.registerTool('phone_wait_for', {
    title: 'Wait for text',
    description: 'Wait until some text appears on screen, for page loads, search results or incoming messages, instead of polling phone_elements. '
      + 'Matches visible text and labels (case-insensitive, contains). Read-only. Returns "Found" or "Not found within N ms" followed by the current element list.',
    inputSchema: {
      text: z.string().describe('Text to wait for, e.g. "Results" or a contact name.'),
      timeout: z.number().int().positive().optional().describe('Max milliseconds to wait (default 10000).'),
    },
    annotations: READ,
  }, wrap(async (a) => {
    const timeout = a.timeout ?? 10000;
    const r = await bridge.run('wait_text', { text: a.text, timeout }, timeout + 5000);
    return text(`${r.found ? 'Found' : 'Not found within ' + timeout + 'ms:'} "${a.text}"\n\n${r.outline}`);
  }));

  // ---------- direct device commands: no navigating Settings by hand ----------

  server.registerTool('phone_volume', {
    title: 'Volume',
    description: 'Read or change a volume stream without touching the screen. Returns JSON with every stream\'s level and max, plus the ringer mode. Use it for loudness; to switch between normal, vibrate and silent use phone_toggle setting="ringer", and for Do Not Disturb phone_toggle setting="dnd". '
      + 'action "get" (default) only reads. Changing volume is reversible; "mute" on the ring stream may switch the phone to vibrate.',
    inputSchema: {
      stream: z.enum(['media', 'ring', 'notification', 'alarm', 'call', 'system']).optional().describe('Which volume (default "media").'),
      action: z.string().optional().describe('"get" (default), "up", "down", "mute", "unmute", "max", an absolute level like "7", or a percentage like "40%".'),
      show: z.boolean().optional().describe('Also show the system volume slider on screen (default false).'),
    },
    annotations: act(),
  }, wrap(async (a) => json(await bridge.run('volume', { stream: a.stream || 'media', action: a.action || 'get', show: !!a.show }))));

  server.registerTool('phone_brightness', {
    title: 'Screen brightness',
    description: 'Read or set screen brightness. Returns JSON {level 0-100, auto}. Reversible. Use it for brightness only; rotation, flashlight and Do Not Disturb are in phone_toggle. If it fails with a permission error, nothing was changed. '
      + 'Setting it needs the "Modify system settings" permission once: grant it with phone_permissions grant=true over USB; otherwise the phone opens that settings page and the user must allow it.',
    inputSchema: { value: z.string().optional().describe('"get" (default), a level "0"-"100" (switches auto off), "auto" or "manual".') },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => json(await bridge.run('brightness', { value: a.value || 'get' }))));

  server.registerTool('phone_toggle', {
    title: 'Quick switches',
    description: 'Read or flip a quick device switch, like the Quick Settings tiles. Returns JSON with the new state. All changes are reversible. '
      + 'flashlight: "on" | "off". rotation: "get" | "auto" | "portrait" | "landscape" (needs "Modify system settings" once). '
      + 'dnd (Do Not Disturb): "get" | "on" (priority only) | "alarms" | "total" (silence everything) | "off" (needs DND access once). ringer: "get" | "normal" | "vibrate" | "silent". '
      + 'Missing permissions: see phone_permissions.',
    inputSchema: {
      setting: z.enum(['flashlight', 'rotation', 'dnd', 'ringer']).describe('Which switch.'),
      value: z.string().optional().describe('New state as listed in the description (default "get": read only).'),
    },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => {
    const v = a.value || 'get';
    if (a.setting === 'flashlight') return json(await bridge.run('torch', { state: v === 'get' ? 'on' : v }));
    if (a.setting === 'rotation') return json(await bridge.run('rotation', { value: v }));
    if (a.setting === 'dnd') return json(await bridge.run('dnd', { state: v }));
    return json(await bridge.run('ringer', { mode: v === 'get' ? '' : v }));
  }));

  server.registerTool('phone_settings', {
    title: 'Open a settings page',
    description: 'Jump straight to a system settings page instead of navigating Settings by hand. It only opens the page; change things with phone_tap/phone_toggle afterwards. '
      + 'Pages: settings, wifi, bluetooth, mobile-data, airplane, hotspot, nfc, location, display, sound, battery, storage, apps, notifications, security, privacy, accessibility, date, language, keyboard, developer, about, dnd, cast, vpn; Android 10+ panels: wifi-panel, internet-panel, volume-panel. '
      + 'Or app=<package> for an app\'s info page (permissions, storage, force stop). ' + RETURNS_OPENED,
    inputSchema: {
      page: z.string().optional().describe('Settings page name from the list in the description (default "settings", the main page).'),
      app: z.string().optional().describe('Package name; opens that app\'s info page instead of page.'),
    },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('settings_page', { page: a.page || (a.app ? '' : 'settings'), app: a.app || '' }), `Opened ${a.app ? 'app info for ' + a.app : a.page || 'settings'}`)));

  server.registerTool('phone_open_link', {
    title: 'Open a link',
    description: 'Open a URL on the phone in the app that handles it: web pages (https://…), app deep links (myapp://…, https app links), maps (geo:lat,lng?q=…), email (mailto:…). '
      + 'Use it for a specific URL or deep link; to launch an app by name use phone_open_app, and for a plain search use phone_web_search. '
      + 'It only opens the page; nothing is sent or submitted. The phone loads the page from the internet. ' + RETURNS_OPENED,
    inputSchema: {
      url: z.string().describe('The full URL or deep link to open.'),
      package: z.string().optional().describe('Force a specific app to handle it, e.g. "com.android.chrome" (default: Android picks).'),
    },
    annotations: act({ openWorldHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('view_url', { url: a.url, package: a.package || '', settle: 4000 }), `Opened ${a.url}`)));

  server.registerTool('phone_web_search', {
    title: 'Web search on the phone',
    description: 'Run a web search on the phone in the default search app or browser, and show the results page. Use it when the user wants the results on their phone; it is a convenience for phone_open_link with a search URL. '
      + 'The query is sent to the phone\'s search provider. ' + RETURNS_OPENED,
    inputSchema: { query: z.string().describe('What to search for.') },
    annotations: act({ openWorldHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('web_search', { query: a.query, settle: 4000 }), `Searched for ${a.query}`)));

  server.registerTool('phone_dial', {
    title: 'Open the dialer',
    description: 'Open the phone dialer with a number filled in. It never places the call: the user presses the call button. '
      + 'If several dialer apps are installed, Android may ask "Complete action using"; tap one. ' + RETURNS_OPENED,
    inputSchema: { number: z.string().describe('Phone number, digits with optional +, spaces or dashes; USSD codes like *123# also work.') },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => actionResult(await bridge.run('dial', { number: a.number, settle: 3000 }), `Dialer opened with ${a.number} (not calling)`)));

  server.registerTool('phone_device_info', {
    title: 'Battery, current app and permissions',
    description: 'Snapshot of device state as JSON: battery (level %, charging, temperature, power saver, screen on), the app in front (package and screen), and which optional permissions Agent Bridge holds (modify system settings, Do Not Disturb access, screen capture, gestures). '
      + 'Read-only. For connection and model use phone_status.',
    inputSchema: {},
    annotations: READ,
  }, wrap(async () => json({ battery: await bridge.run('battery'), app: await bridge.run('current_app'), permissions: await bridge.run('permissions') })));

  server.registerTool('phone_notifications', {
    title: 'Recent notifications',
    description: 'List notifications that arrived on the phone since the Agent Bridge service started, newest first, as JSON {app: package name, text, time: epoch ms}. Older notifications are not available. '
      + 'Reading does not open, dismiss or reply to anything on the phone. clear=true only empties Agent Bridge\'s own list after returning it (so the next call shows only new ones); the phone\'s notification shade is untouched.',
    inputSchema: {
      limit: z.number().int().positive().optional().describe('Max notifications to return (default 20).'),
      clear: z.boolean().optional().describe('After returning, forget these in Agent Bridge so the next call lists only newer ones (default false). Does not dismiss them on the phone.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, wrap(async (a) => json(await bridge.run('notifications', { limit: a.limit ?? 20, clear: !!a.clear }))));

  server.registerTool('phone_clipboard', {
    title: 'Clipboard',
    description: 'Read the phone clipboard, or replace it with set="text" (handy for pasting long text into apps). Returns JSON {clipboard: text or null, set: true if it was changed}. '
      + 'Setting overwrites whatever the user had copied. Android 10+ hides the clipboard from background apps, so a read can come back empty unless Agent Bridge is in front.',
    inputSchema: { set: z.string().optional().describe('Text to put on the clipboard. Omit to just read it.') },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => json(await bridge.run('clipboard', a.set != null ? { set: a.set } : {}))));

  server.registerTool('phone_wake', {
    title: 'Wake the screen',
    description: 'Turn the screen on if it is off, so the agent can see and act. A PIN, pattern or password lock stays locked: ask the user to unlock it on the phone (never ask for the PIN). '
      + 'Harmless if the screen is already on. Returns JSON {screen: "on", note}.',
    inputSchema: {},
    annotations: act({ idempotentHint: true }),
  }, wrap(async () => json(await bridge.run('wake'))));

  server.registerTool('phone_permissions', {
    title: 'Agent Bridge permissions',
    description: 'Check which optional permissions Agent Bridge has, as JSON (modify system settings, Do Not Disturb access, screen capture, gestures), with what each unlocks. '
      + 'grant=true switches on the ones that can be granted silently (Modify system settings, Do Not Disturb access) using adb; it needs the phone on USB and changes no user data. '
      + 'Use it when phone_brightness, phone_toggle rotation/dnd or screenshots report a missing permission.',
    inputSchema: { grant: z.boolean().optional().describe('Grant the missing optional permissions over USB (default false: only report).') },
    annotations: act({ idempotentHint: true }),
  }, wrap(async (a) => json(await bridge.run(a.grant ? 'grant_permissions' : 'permissions', {}, 30000))));

  // ---------- files ----------
  server.registerTool('phone_send_files', {
    title: 'Send files to the phone',
    description: 'Copy files from this computer to the phone over Wi-Fi or USB, with no cloud. They land in Downloads/Agent Bridge on the phone. '
      + 'Returns a JSON list of {name, size, saved: path on the phone}. Large files can take minutes. Needs a connected phone (check phone_status); for files going the other way, from the phone to this computer, use phone_received_files.',
    inputSchema: { paths: z.array(z.string()).min(1).describe('Absolute paths of files on this computer.') },
    annotations: act(),
  }, wrap(async (a) => json(await bridge.run('send_files', { paths: a.paths }, 30 * 60 * 1000))));

  server.registerTool('phone_received_files', {
    title: 'Files from the phone',
    description: 'List files the user sent from the phone to this computer (Share → Agent Bridge), newest first, as JSON {folder: local folder, files: [{name, size, time}]}, so you can open or read them with your file tools. Read-only. To send files to the phone instead, use phone_send_files.',
    inputSchema: { limit: z.number().int().positive().optional().describe('Max files to list (default 20).') },
    annotations: READ,
  }, wrap(async (a) => json(await bridge.run('received_files', { limit: a.limit ?? 20 }))));
}

export async function startServer() {
  const bridge = new Bridge({ log, host: true });
  const server = new McpServer({ name: 'android-agent-bridge', version: VERSION });
  registerTools(server, bridge);
  registerPrompts(server);
  await server.connect(new StdioServerTransport());
  bridge.ensure().then(async () => {
    if (bridge.hub) {
      const p = await bridge.run('pair');
      log(`pair a phone at ${p.page}`);
    } else log('using the bridge already running on this computer');
  }).catch((err) => log(err.message));
  process.stdin.on('close', () => { bridge.close(); process.exit(0); });
}
