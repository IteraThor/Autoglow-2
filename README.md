# AutoGlow 2: Status Light for Autodarts

Real-time WLED lighting for Autodarts boards, driven by your live games.

## Install (recommended: Fedora Linux with SUIT)
The recommended way to run AutoGlow is on **Fedora Linux**, installed through **[SUIT](https://github.com/IteraThor/SUIT)**. Follow the instructions in the SUIT repository; it sets up AutoGlow for you.

## Install (Linux, manual)
To install without SUIT, open a terminal on the computer that runs Autodarts and run this as your normal user, **without** `sudo` in front:
```bash
curl -fsSL https://github.com/IteraThor/Autoglow-2/releases/latest/download/install.sh | bash
```
It downloads the ready-built AutoGlow (nothing is compiled, it takes seconds), asks for your password once for `sudo`, starts AutoGlow as the `autoglow` service and installs the Chrome extension. Then open **http://localhost:8080** (or **http://autoglow.local:8080**) and restart Chrome once so the extension appears.

Works on Debian/Ubuntu, Raspberry Pi OS (64-bit), Fedora and other Linux with systemd, on x86_64 and 64-bit ARM. AutoGlow lives in `~/autoglow`.

Status: `sudo systemctl status autoglow` · Logs: `journalctl -u autoglow -f`

## Install (Windows)
> [!WARNING]
> **Windows is not a supported platform.** AutoGlow is developed and tested on Linux only. The Windows build is not tested at all and you should expect a lot of bugs and missing features. Use Linux if you can.

Download **autoglow-windows-x86_64.zip** from the [latest release](https://github.com/IteraThor/Autoglow-2/releases/latest), extract it to a folder of your choice and double-click **run_autoglow.bat** (or `autoglow.exe`). Then open **http://localhost:8080**. Nothing needs to be installed or compiled. To update, extract the new zip over the same folder; your settings are kept.

For the Chrome extension, open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked** and select the `chrome_extension` folder inside the AutoGlow folder.

## Chrome extension (AutoGlow Bridge)
AutoGlow receives live game events from the **AutoGlow Bridge** extension while you play on **https://play.autodarts.com**. Chrome must run on the **same computer** as AutoGlow and stay open with a play.autodarts.com tab.

* Installed automatically for Chrome, Chromium, Brave and Edge. Restart the browser once.
* **Flatpak browsers / manual:** open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked** and select the `chrome_extension` folder.

The icon shows **ON** while AutoGlow receives the game. The extension only reads the data the Autodarts page already gets. It never sends anything to Autodarts and never reads your login.

## LED matrix
An LED matrix (WS281x, for example 8×8, 16×16, 32×8 or several panels in a chain) on a WLED controller shows scores, checkouts, names and dart animations during the game.

1. **Setup › Controllers › Run guided setup:** choose **Matrix** for its pin, then the size and the wiring. A test picture on the matrix shows when the wiring is right.
2. **Matrix** in the menu: pick a ready-made show, or tap a moment (180, bust, leg won, …) and pick its animation.

## Studio on TVs and other screens
Open **`http://<this PC>/tv`** on any screen, or scan the QR code in **Studio › Screens**. It picks what the screen can play and remembers it: the full page (PCs, phones, new TVs), a lighter page, or one video drawn by this PC (any TV that plays video). **Studio › Screens** shows every open screen as green, yellow or red and switches a screen's mode without its remote.

| Screen | Gets |
|---|---|
| PC, Mac, phone, tablet | Full page |
| Smart TV from about 2018 on | Video (WebRTC), else the light page |
| Older smart TV, old tablet | Video (HLS) or still pictures |
| TV without a usable browser | **Play on TV** (its own media player, DLNA), or HDMI from this PC |
| Always works | An HDMI cable from this PC: Screens › This PC's screens |

* **Short address:** the installer lets AutoGlow use port 80 and opens it in the firewall, so the address has no `:8080`.
* **Network:** a cable for this PC is best; on WiFi use 5 GHz. The installer turns WiFi power saving off (it makes TVs stutter).
* **Dart detection comes first:** while this PC draws the video, it eases off by itself when Autodarts falls behind.
* **Testing old TV browsers:** `tests/old-browsers.sh` opens `/tv` in old Chromium versions with TV user agents.

## Updating
```bash
bash ~/autoglow/install.sh
```
Run it as your normal user, without `sudo`. It fetches the latest release in seconds and restarts AutoGlow. Your settings, flows, profiles and Studio data are kept.

**Installed from a git clone or ZIP before?** Follow the install steps above. The install command copies your settings into `~/autoglow` and moves the service there; the old folder is left as it was and can be deleted afterwards.

**Coming from the Python AutoGlow (2.2 and older)?** If it was installed with git (also by SUIT), update it the way you always did: press **Update** in SUIT, or run `git pull` and `sudo bash setup.sh` in its folder. It switches to the new AutoGlow and downloads it ready-built; your settings, flows and profiles are kept.

**Building from source** (development, or a CPU without a ready-built release): `git clone https://github.com/IteraThor/Autoglow-2.git`, then `sudo bash setup.sh` in that folder. Update with `git pull` and `sudo bash setup.sh`; a checkout of a release downloads its ready-built program instead of building.

## Classic mode (AutoGlow 1)
The original AutoGlow lives on its own page, **Classic** in the menu. It is the simple USB-only status light: it listens to the Autodarts Board Manager on this computer (`http://localhost:3180`) and sends one color per board status (Throw, Takeout, Takeout in progress, Starting, Stopped, Calibrating, Error) to a WLED ESP32 plugged in over USB. No Wi-Fi, Autodarts login or Chrome extension needed.

* Switch it **On**, pick an effect and color per status and press **Save**. **Test** shows a look right away.
* The ESP32 is found on its own (CP210x, CH340, FTDI, ESP32-S2/S3); enter the port (e.g. `/dev/ttyUSB0` or `COM3`) if it is not.
* It runs next to the Flow Matrix. Do not also add the USB controller under **Setup**.
* The installer adds the AutoGlow user to the `dialout` group for USB access; log out and in once (or restart) afterwards. Settings are kept in `classic.json`.

## Settings
* **Port:** `8080`, changeable with `AUTOGLOW_PORT`. The extension only connects to 8080.
* **Config file:** `config.json`, or set `AUTOGLOW_CONFIG`. Logs go to `autoglow.log`; `AUTOGLOW_DEBUG=1` logs more.
* **Access PIN:** by default anyone on your network can change settings. Set a PIN under **Settings → Access PIN**. Forgot it? Stop AutoGlow, delete `access_pin_hash` from `config.json` and start again.
