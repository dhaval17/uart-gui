# @dhaval/uart-gui

A simple Electron-based desktop application to visually test and monitor serial connections using the [@dhaval/uart.js](https://www.npmjs.com/package/@dhaval/uart.js) module.

## Features
* **Guided setup:** numbered steps — Port → Baud rate → Data bits & parity → Connect.
* **Port detection:** lists serial adapters (and socat pseudo-terminals), hiding empty `ttyS` placeholders and terminal sessions.
* **Baud rate detection:** waits for the device to send, then sweeps the common rates and picks the one that yields readable text.
* **Data bits & parity detection:** infers 7E1, 7O1, 7N1, 8N1, 8E1 or 8O1 from the received bits (needs real hardware).
* **Live monitor:** text view that shows prompts without a trailing newline, or a hex dump; auto-scroll, copy, save, and right-click to copy a selection.
* **Send box:** choose the line ending (None, LF, CR, CR+LF), with ↑/↓ command history.
* **Line ending detection:** spots whether the device ends its lines with CR+LF, LF or CR (and matches the send box to it), and a **Probe** button tries each ending to find the one the device answers.
* **Repeater:** send a request (escapes like `\r`, `\x1b` work), see the reply as text or hex with its timing, edit and resend; every send is kept in a history list.
* **Intruder:** mark positions in a template with `§…§` and send it once per payload (a list or a number range), as Sniper or Battering ram; match text in the replies, stop on a match, and spot replies of an unusual length. Results copy as CSV.
* **Collapsible side panels:** fold the Connection panel and the Tools panel into thin rails to give the monitor more room.
* **Cross-Platform:** Works on Linux, Windows, and macOS.

---

## Screenshots

Captured on a real router console (a ZTE-chipset router) over a PL2303 USB-serial adapter, except the Intruder shot, which uses a simulated device on a virtual serial port so no login attempts reach the router.

**1. Pick the port** — Detect lists the serial adapters found.

![Port detection dropdown listing /dev/ttyUSB0](screenshots/01-select-port.png)

**2. Detect the baud rate** — the device must be sending (here the router was rebooting); each common rate is tried in turn.

![Baud rate detection in progress](screenshots/02-baud-detecting.png)

![Baud rate detected as 115200, with garbage at the wrong rates for comparison](screenshots/03-baud-detected.png)

**3. Detect data bits & parity** — inferred from the received bits.

![Data bits and parity detected as 8N1](screenshots/04-framing-detected.png)

**4. Connect** — the boot log streams into the monitor, and step 5 has already spotted that the router ends its lines with CR+LF.

![Connected, showing the router's boot log and CR+LF detected](screenshots/05-connected-boot-log.png)

**5. Probe the line ending** — an empty line is sent with LF, CR and CR+LF; the router answers each with its login prompt, and CR+LF is picked to match its own output.

![Line ending probe: each ending gets a reply and CR+LF is chosen](screenshots/06-line-ending-probe.png)

**6. Repeater** — send a request, see the exact reply (control bytes shown as escapes) with its timing, and reload earlier sends from the history.

![Repeater showing the router's login prompt reply and two history entries](screenshots/07-repeater.png)

**7. Intruder** — one template, many payloads: here a list of command names, where the hidden `debug` and `factory` commands stand out by reply length and `debug` matches "enabled". *(Simulated device.)*

![Intruder results with unusual reply lengths highlighted and the debug command matched](screenshots/08-intruder.png)

**8. Collapse the side panels** — more room for the monitor; the Connection rail keeps a tick for each finished step.

![Both side panels collapsed, the Connection rail showing five ticks](screenshots/09-panels-collapsed.png)

---

## Installation

You can install this GUI globally using npm. Ensure you have [Node.js](https://nodejs.org/) installed on your machine.

```bash
npm install -g @dhaval/uart-gui

```

---

## Usage

Once installed globally, you can launch the application from anywhere in your terminal by simply typing:

```bash
uart-gui

```

This will open the Electron desktop application.

1. **Port Path:** Enter your hardware path (e.g., `/dev/ttyUSB0` for Linux, `COM3` for Windows).
2. **Baud Rate:** Enter the baud rate for your device (e.g., `9600`, `115200`).
3. **Data Bits & Parity:** Configure as needed for your specific hardware.
4. Click **"Connect & Listen"** and watch the output area for incoming serial data!

---

## Testing Without Hardware (Linux/Ubuntu)

If you don't have physical hardware to test with, you can mock a hardware serial port using `socat` to create a virtual "loopback" cable.

### 1. Install socat

```bash
sudo apt update && sudo apt install socat

```

### 2. Create Virtual Serial Ports

Run the following command to create two linked pseudo-terminals (PTYs):

```bash
socat -d -d pty,raw,echo=0 pty,raw,echo=0

```

*Leave this terminal running!* It will output two paths, something like:

```text
2026/08/01 22:30:00 socat[12345] N PTY is /dev/pts/2
2026/08/01 22:30:00 socat[12345] N PTY is /dev/pts/3

```

### 3. Connect via the GUI

1. Open the `uart-gui` application.
2. In the **Port Path** field, enter the first virtual port (e.g., `/dev/pts/2`).
3. Click **Connect & Listen**.

### 4. Send Mock Data

Open a new terminal window and send data to the *other* virtual port (e.g., `/dev/pts/3`):

```bash
echo "Hello from the virtual hardware!" > /dev/pts/3

```

Look at your GUI window—you will see the data successfully appear in the text area!

---

## Local Development

If you want to clone this repository and modify the GUI:

1. Clone the repository and navigate into the folder.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run the app with the `@dhaval/uart.js` version installed from npm (disables the Linux sandbox for easy local testing):
   ```bash
   npm start
   ```

### Developing against a local uart.js

To change the library and the GUI together without publishing to npm, check out
[uart.js](https://github.com/dhaval17/uart.js) next to this repository and install its dependencies:

```text
Github/
├── uart.js/     # npm install here once
└── uart-gui/
```

Then start the GUI with:

```bash
npm run dev
```

This rebuilds `../uart.js` (`npm run build`) and launches the app with it loaded instead of
the npm package; the terminal prints `[uart-gui] Using local uart.js from ...` to confirm.
After editing uart.js, close the app and run `npm run dev` again.

If your checkout lives elsewhere, point to it explicitly:

```bash
UART_JS_PATH=/path/to/uart.js npm run dev
```

`package.json` keeps depending on the published `@dhaval/uart.js`, so `npm install` and
`npm publish` are unaffected.
