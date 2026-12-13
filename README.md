<p align="center">
  <a href="https://rithwikbandi.github.io/driveway/"><img src="docs/hero.svg" alt="Driveway: your external drive, streaming to every screen at home" width="100%"></a>
</p>

<p align="center">
  <a href="https://rithwikbandi.github.io/driveway/"><img alt="Website" src="https://img.shields.io/badge/website-live-ff6a45?style=for-the-badge&labelColor=16161d"></a>
  <img alt="macOS" src="https://img.shields.io/badge/macOS-13%2B-c25bff?style=for-the-badge&logo=apple&logoColor=white&labelColor=16161d">
  <img alt="Node.js" src="https://img.shields.io/badge/node-22.13%2B-36d0e0?style=for-the-badge&logo=nodedotjs&logoColor=white&labelColor=16161d">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-46ff9a?style=for-the-badge&labelColor=16161d">
</p>

<p align="center">
  <b>Plug a drive into your Mac. Open a link on your phone. Watch.</b><br>
  Driveway turns your Mac into a private streaming server for any external drive:<br>
  films, series and photos on your iPhone, iPad, TV browser or another laptop, over your own Wi-Fi.
</p>

<p align="center">
  <img src="docs/showcase.jpg" alt="Driveway on a MacBook, iPad and iPhone" width="100%">
</p>

---

## ✦ Why Driveway

|  |  |
|---|---|
| **▶ Plays everything** | MKV, AVI, HEVC, AV1, 4K HDR, Dolby audio, old DVD rips. What the phone can't play is repackaged or converted live, using the Mac's hardware encoder. |
| **⏩ Instant skipping** | Tap +10 s five times or jump to 1:45:00: playback continues in a fraction of a second. |
| **💬 Every subtitle & audio track** | Pick any language. Text subtitles load progressively; Blu-ray picture subtitles are drawn on the Mac. |
| **🗂 Finder-like browsing** | Sidebar on Mac and iPad, tab bar on iPhone, breadcrumbs, labelled back button, search across the whole drive. |
| **🖼 Photos, properly** | Full-screen swipe viewer with pinch to zoom; iPhone HEIC photos shown everywhere. |
| **⏯ Picks up where you left off** | Continue watching, next-episode countdown, remembered audio and subtitle language. |
| **🔒 Read-only by design** | Your drive is never written to. Previews, settings and history live on the Mac. A PIN guards the app. |
| **📱 Feels like an app** | Add to Home Screen on iPhone or iPad for a full-screen app with its own icon. No App Store, no cloud, no account. |

---

## ⚡ Install in two minutes

**You need:** a Mac (macOS 13+), [Node.js 22.13+](https://nodejs.org) and ffmpeg.

```bash
brew install node ffmpeg                         # if you don't have them yet

git clone https://github.com/RithwikBandi/driveway.git
cd driveway
npm install && npm run build

npm run drive -- "/Volumes/My Drive"             # once: which drive to serve
npm start
```

Driveway prints a link, a **QR code** and a **PIN**:

```
  Driveway is running (read-only)

  Drive:   /Volumes/My Drive
  Open:    http://192.168.1.20:8765
  PIN:     482913     (change: npm run pin -- 123456)
```

Scan the QR code with your phone (same Wi-Fi), enter the PIN, and you're in. In Safari tap **Share → Add to Home Screen** to get the app icon.

> **Next time:** double-click **`Start Driveway.command`** in the folder. If only one external drive is plugged in, Driveway finds it on its own.

---

## 🧭 How it works

```mermaid
flowchart LR
    D[("External drive<br/>read-only")] -->|USB| M["Your Mac<br/>Driveway server"]
    M -->|"Wi-Fi · HLS stream"| P["📱 iPhone"]
    M -->|"Wi-Fi"| T["📲 iPad"]
    M -->|"Wi-Fi"| L["💻 Any browser"]
```

Your Mac reads the file from the drive and sends it to the device over your home network. Nothing goes to the internet. For each video it picks the fastest route:

| Route | When | Cost |
|---|---|---|
| **Direct** | MP4 / MOV the device already plays | Byte-range streaming, near zero CPU |
| **Repackage** | MKV with H.264 / HEVC video | Video copied untouched into a phone-friendly stream |
| **Convert** | AV1, MPEG-2, AVI, picture subtitles… | Live conversion on the Mac's hardware encoder, HDR kept |

The player keeps minutes of video ready ahead of you and a few minutes behind, so skips land instantly. A jump outside that window starts a fresh stream at that exact second.

---

## 📸 Screens

<table>
  <tr>
    <td width="33%"><img src="docs/screens/phone-home.jpg" alt="Home on iPhone"></td>
    <td width="33%"><img src="docs/screens/phone-series.jpg" alt="Series on iPhone"></td>
    <td width="33%"><img src="docs/screens/phone-photo.jpg" alt="Photo viewer on iPhone"></td>
  </tr>
  <tr>
    <td align="center"><sub>Home &amp; Continue watching</sub></td>
    <td align="center"><sub>Series with progress</sub></td>
    <td align="center"><sub>Full-screen photos</sub></td>
  </tr>
</table>

<img src="docs/screens/desktop-player.jpg" alt="Video player with subtitles">
<p align="center"><sub>The player: ±10 s, scrub previews, subtitles, audio tracks, speed, Picture in Picture, AirPlay</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/screens/desktop-movies.jpg" alt="Movies folder"></td>
    <td width="50%"><img src="docs/screens/desktop-player-subs.jpg" alt="Subtitle menu"></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screens/desktop-photos.jpg" alt="Photo album"></td>
    <td width="50%"><img src="docs/screens/ipad-anime.jpg" alt="iPad layout"></td>
  </tr>
</table>

<sub>Screenshots use a made-up demo library.</sub>

---

## 🛠 Commands

| Command | Does |
|---|---|
| `npm start` | Start the server (keeps the Mac awake while it runs) |
| `npm run drive -- "/Volumes/X"` | Choose which drive to serve |
| `npm run pin -- 123456` | Change the PIN (4–8 digits); devices log in again |
| `npm run build` | Rebuild the web app after changing it |

`PORT=9000 npm start` uses another port. `DRIVEWAY_ROOT=/path npm start` serves a folder for one run.

---

## 🔒 Safety & privacy

- **The drive is only read.** No file on it is created, changed or deleted, not even `.DS_Store`.
- **Everything Driveway writes stays on the Mac:** previews and stream pieces in `~/Library/Caches/driveway` (size-capped), settings and PIN in `~/.config/driveway`.
- **Home network only.** The server listens on your Wi-Fi; nothing is uploaded anywhere.
- **PIN-protected,** with a signed cookie that resets when you change the PIN.

---

## ❓ Good to know

- **The Mac has to stay on** with the drive plugged in while you watch. Driveway stops it from sleeping while it runs.
- **Wi-Fi is the speed limit** for big 4K files: 5 GHz and being near the router help most.
- **Spinning hard drives** are slower the first time a big folder opens; previews are cached after that.
- **Away from home?** Pair it with a private network such as Tailscale. Don't expose the port to the internet.

<details>
<summary><b>Project layout</b></summary>

```
bin/driveway.js        start, drive and PIN commands
server/                Fastify server: files, streaming (HLS), previews, search index
web/src/               React app: home, folders, player, photo viewer, search
Start Driveway.command double-click launcher
```
</details>

---

<p align="center">
  <sub>MIT licensed · built by <a href="https://github.com/RithwikBandi">Rithwik Bandi</a> · <a href="https://rithwikbandi.github.io/driveway/">rithwikbandi.github.io/driveway</a></sub>
</p>
