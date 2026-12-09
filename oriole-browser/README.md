# Oriole Exam Browser

A Windows app that opens your school's Oriole site in a **locked window**, so an exam can only be taken in a controlled place. It works like
Safe Exam Browser, but it is built for Oriole and shares Oriole's offline features (the exam and unsent answers are kept safely inside the app).

## What it does

- Opens full-screen in **kiosk mode**: always on top, no title bar, and the student can't close it until the exam is over.
- Shows **only your Oriole site** (plus sign-in sites you list, such as Microsoft). Other websites and new windows are refused.
- Refuses to run the exam if a **second screen** is connected, and carries on by itself when it is removed.
- Blocks **screenshots and screen recording** of its window.
- Blocks developer tools, printing, saving, new tabs/windows, and the full-screen toggle.
- Swallows **Alt+Tab, the Windows key (so Win+Tab too), Alt+Esc, Alt+F4 and Ctrl+Esc** while the exam window is in front (the *key guard*, below).
- Lets the camera and microphone work **without a pop-up** (the usual pop-up takes focus and used to cause false flags).
- Proves itself to the server on every request, so an exam set to "Require the Oriole Exam Browser" **can't be opened in Chrome or Edge**.
- Keeps its own storage, so the saved exam and any unsent answers survive a restart and can't be cleared from the browser's settings.
- When the exam is over (the result or receipt page), it **unlocks by itself** so the student can close it.
- Staff can quit during an exam with **Ctrl + Alt + Shift + Q** and the exit password.

### Not built yet
- Checking for **prohibited programs** (Zoom, AnyDesk, TeamViewer…) and virtual machines.
- A background sender that works when the app is closed. Today unsent answers go out the next time the app is opened.
- Automatic updates.

### Honest limits
No software can stop a determined cheater on their own hardware (a phone, a second computer, a camera pointed at the screen). The
**secret key is stored inside the app** and a determined student could dig it out — it protects against ordinary use of Chrome or Edge,
not against someone willing to take the app apart. Use it together with proctoring, and install it on school computers.

## Setting it up (IT team, once)

You need a computer with **Node.js 20+** to build the app. The lab computers need nothing but the app.

**1. Choose a secret key** (any long random text) and keep it safe:
```powershell
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
```

**2. Give the server the same key.** In cPanel's Node.js app settings add the environment variable
`ORIOLE_BROWSER_KEY` = your key, and restart the app. (Optional: `ORIOLE_BROWSER_MIN_VERSION` = e.g. `1.0.0` refuses older copies of the app.)
Until this is set, an exam that requires the Oriole Exam Browser **refuses everyone** (it fails closed).

**3. Make the exit password hash** (for staff to quit during an exam) — replace `my-password`:
```powershell
$b = [Text.Encoding]::UTF8.GetBytes("my-password"); ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)) -replace "-","").ToLower()
```

**4. Create `config.json`** next to this README (copy `config.example.json`):
```json
{
  "startUrl": "https://oriole.jevislab.com",
  "key": "<the key from step 1>",
  "exitPasswordHash": "<the hash from step 3>",
  "extraAllowedHosts": ["login.microsoftonline.com"]
}
```
`config.json` holds the secret key and is **never committed** to git.

**5. Build the app** (in this folder):
```powershell
npm install
node node_modules/electron/install.js      # only if npm says Electron's program file is missing
npm run pack                               # makes release\win-unpacked
```
(`npm run dist` makes a single Setup .exe instead, but it needs a computer that allows building installers — some locked-down
computers refuse with `spawn EPERM`.)

**6. Install on each lab computer** (as Administrator; also works from Group Policy or a deployment tool):
```powershell
powershell -ExecutionPolicy Bypass -File installer\install.ps1 -Source "<path to release\win-unpacked>"
```
This copies the app to `C:\Program Files\Oriole Exam Browser`, registers the `oriole://` link and adds a desktop shortcut.
`installer\uninstall.ps1` removes it again (add `-RemoveData` only when no student has unsent answers).

To try it on your own computer without administrator rights, add `-CurrentUser` to either script: the app goes to
`%LOCALAPPDATA%\Programs\Oriole Exam Browser`, the link and the shortcut are for your account only.

**7. Turn it on for an exam:** in the exam builder, under the lock-down settings, switch on **Require the Oriole Exam Browser**.
On the check-in page a student in Chrome or Edge now sees a button that opens the exam in the app.

**8. Try it on one computer first** — see "Before an exam" below.

### Updating
Build again, run `install.ps1` again. Raise `ORIOLE_BROWSER_MIN_VERSION` to force old copies out.
Change the version in `package.json` before a new build.

## The key guard (Alt+Tab, the Windows key)
Windows handles these keys before any program sees them, so the exam window can't stop them by itself. In locked mode the app starts a small
helper, `assets/keyguard.ps1`, that watches the keyboard and **swallows exactly**: the Windows key (so Win+Tab, Win+D, the Start menu …),
Alt+Tab, Alt+Esc, Alt+F4 and Ctrl+Esc — and **only while the exam window is the one in front**. Everything else passes through, including
Task Manager (Ctrl+Shift+Esc), which is deliberately left available as the way out if anything goes wrong. It **never records, logs or
sends a key**, and it stops by itself the moment the app closes. Turn it off with `"blockSystemKeys": false` in `config.json`; make the
exam refuse to run without it with `"requireKeyGuard": true`.

Things to know:
- **Some security software blocks it.** A keyboard hook looks like a keylogger to some products (for example Microsoft Defender for
  Endpoint). If it can't start, the exam carries on without it (unless `requireKeyGuard` is set). Ask IT to allow `oriole-keyguard.ps1`
  (the app copies it to its data folder when it starts).
- **Two combinations can't be blocked by any program:** Ctrl+Alt+Del and Win+L (lock the PC).
- **For lab computers, the stronger option is Windows' own Keyboard Filter** (Windows Enterprise/Education; IT, administrator): it blocks
  Alt+Tab, Win+Tab, the Windows key and others at the operating-system level, for the exam account, without any helper. See Microsoft's
  "Keyboard Filter" documentation. Using both together is fine.
- It has **not been tested on a real keyboard on a managed computer yet** — see "Before an exam" below, step 4b.
## Before an exam: a quick test on one lab computer
1. Install the app. Start it from the desktop shortcut: it should fill the screen and show your Oriole sign-in.
2. Sign in as a test student and open an exam that requires the Oriole Exam Browser. Check-in should work; in Chrome the same exam is refused.
3. Plug in a second monitor: the exam pauses with a message, and carries on when it is unplugged.
4. Try Alt+F4 and F12: nothing happens. Take a screenshot: the app window comes out black.
4b. Press Alt+Tab, the Windows key and Win+Tab: nothing should happen while the exam is in front. Task Manager (Ctrl+Shift+Esc) should still open.
5. Finish the exam: the result page appears and the window unlocks so it can be closed.
6. Staff exit: Ctrl+Alt+Shift+Q, then the exit password.

## For developers
```powershell
npm install
npm run start     # a relaxed window (not locked) pointing at startUrl — needs a config.json
npm run start:locked   # the REAL locked kiosk mode, unpackaged. Set exitPasswordHash in config.json first, or you can only get out with Task Manager (Ctrl+Shift+Esc)
npm run smoke     # launches the real app against a tiny local server and checks the proof headers, the bridge and that it can't leave
```
The rules (which pages are allowed, which keys are stopped, the proof, the exit password) are plain functions in `src/policy.ts`, tested from
the main project (`npx vitest run test/oriole-browser-policy.test.ts`). The server side is `server/lockedBrowser.ts`; the website side is
`src/lib/orioleBrowser.ts`; both agree on `shared/orioleBrowser.ts`. The dev switches (`--dev`, `--smoke`, `--config=`) only work in an
unpackaged copy — the installed app ignores them, so a student can't start it in a relaxed mode.
