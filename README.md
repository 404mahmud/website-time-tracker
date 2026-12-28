<p align="center">
  <img src="icons/icon128.png" width="96" alt="Website Time Tracker icon">
</p>

<h1 align="center">Website Time Tracker</h1>

<p align="center">
  A free Chrome extension that shows the 10 websites you spend the most time on.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#how-to-use-it"><b>How to use it</b></a> ·
  <a href="#what-counts-as-time"><b>What counts as time</b></a> ·
  <a href="#troubleshooting"><b>Troubleshooting</b></a> ·
  <a href="#for-developers"><b>For developers</b></a>
</p>

---

## What it does

- **Top 10 websites**, sorted by time spent
- **Three views:** today, the last 7 days and all time
- **Live timer:** a green dot marks the website being counted now
- **Resets:** clear one website, today, or everything
- **Private:** all data stays on your computer

## Install

You need Google Chrome 104 or newer on a computer. The extension isn't in the Chrome Web Store, so you add it by hand. It takes about a minute.

1. **Download it:** [**TimeTracker.zip**](https://github.com/404mahmud/website-time-tracker/releases/latest/download/TimeTracker.zip) (latest version). Older versions are on the [Releases page](https://github.com/404mahmud/website-time-tracker/releases).
2. **Unzip it** into a folder you will keep. Chrome runs the extension from this folder, so don't move or delete it later.
3. **Open the extensions page.** Type `chrome://extensions` in Chrome's address bar and press Enter.
4. **Turn on Developer mode** with the switch at the top right.
5. **Click Load unpacked** and select the unzipped `TimeTracker` folder: the one with the file `manifest.json` in it.
6. **Pin it.** Click the puzzle-piece icon next to the address bar, then the pin next to Website Time Tracker.

<details>
<summary><b>How to update or remove it</b></summary>

- **Update:** download the latest ZIP and copy its files over the ones in your folder. Then open `chrome://extensions` and click the reload arrow on the extension's card. Your recorded time is kept.
- **Remove:** open `chrome://extensions` and click **Remove** on the extension's card. This also deletes your recorded time.

</details>

## How to use it

Browse as usual, then click the blue clock icon.

| To do this | Use |
|---|---|
| Change the period | **Today**, **Last 7 days** or **All time** |
| Clear one website for the period shown | Point at its row and click **✕** |
| Clear today's time | **Reset today** |
| Clear all history | **Reset everything** |

You are asked to confirm before anything is cleared. Cleared time can't be brought back.

## What counts as time

| Situation | Counted? |
|---|---|
| The tab you are looking at, in the Chrome window you are using | Yes |
| Tabs in the background | No |
| You switch to another program or minimise Chrome | No |
| No mouse or keyboard use for 60 seconds | No, unless the tab is playing sound |
| The screen is locked or the computer is asleep | No |
| Chrome's own pages, such as `chrome://extensions` | No |

Time is grouped by website, so `www.youtube.com` and `youtube.com` are one entry. Other subdomains, such as `mail.google.com`, are listed separately.

History is kept for about 90 days, so **All time** covers that period.

## Troubleshooting

- **"Manifest file is missing or unreadable":** you selected the wrong folder. Choose the one with `manifest.json` directly inside it.
- **No time is shown:** open a normal website, stay on it for a few seconds, then click the icon again.
- **Some time is missing after a crash:** time is saved once a minute, so the last minute can be lost.

Something else? [Open an issue](https://github.com/404mahmud/website-time-tracker/issues) and say what you did, what happened, and your Chrome version.

## Privacy and permissions

There is no account, no adverts and no tracking by anyone else. Nothing is sent anywhere.

| Permission | Why it is needed |
|---|---|
| `tabs` | To see which website is open in the active tab |
| `storage` | To save your times on your computer |
| `idle` | To pause when you step away |
| `alarms` | To save the time every minute |
| `favicon` | To show website icons from Chrome's own cache |

## For developers

Plain JavaScript (Manifest V3), with no build step and no dependencies. Edit a file, then reload the extension in `chrome://extensions`.

| Path | What it does |
|---|---|
| `manifest.json` | Extension definition and permissions |
| `background.js` | Service worker: the timer, storage and resets |
| `popup.html`, `popup.css`, `popup.js` | The window that opens from the icon |
| `icons/` | Toolbar icons |
| `.github/` | Builds and publishes a release |

<details>
<summary><b>Publishing a new version</b></summary>

1. Change `version` in `manifest.json`, for example to `1.1.0`, and commit it.
2. Optionally, write the release notes in `.github/release-notes/v1.1.0.md`.
3. Push a tag with the same number:

```
git tag v1.1.0
git push origin main v1.1.0
```

GitHub then builds `TimeTracker.zip` and publishes the release. It stops if the tag and `manifest.json` don't match.

</details>
