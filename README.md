# Tape

YouTube music in your [Orca](https://github.com/stablyai/orca) sidebar.

Paste a song or a whole playlist and it becomes a **tape** you can play, shuffle and skip through
without leaving your workspace. The music video plays along on a small glowing screen, or as live
ASCII art if you prefer. Tape also shows the agents in your other workspaces that are waiting on you.

![Tape in the Orca sidebar](assets/cover.png)

## What it does

- **Tapes**: a YouTube playlist becomes a tape. Press ⟳ to pull in songs you add on YouTube later.
  Make your own mixes and copy tracks between them.
- **The screen** has three looks: `video` (the real picture), `ascii` (letters that follow edges)
  and `dots` (braille). It glows with the beat and shows static between tracks.
- **Controls** live in the panel, the status bar (click to play or pause) and on the keyboard,
  even while the panel is closed.
- **Elsewhere** lists agents in other workspaces that are blocked or waiting on you. Click one
  to jump to it.

## Install

Tape plays through three free tools. Install them first:

| System | Command |
| --- | --- |
| Fedora | `sudo dnf install mpv yt-dlp ffmpeg` |
| Ubuntu / Debian | `sudo apt install mpv ffmpeg` and `pipx install yt-dlp` (apt's yt-dlp is often too old) |
| Arch | `sudo pacman -S mpv yt-dlp ffmpeg` |
| macOS | `brew install mpv yt-dlp ffmpeg` |

Then install the plugin:

```sh
orca plugin install ICEQ-JO/tape-orca
```

If a tool is missing, the panel says which one and gives the command for your system.

Tested on Linux. It should work on macOS. Windows is not supported yet.

## Use

1. On YouTube, open a playlist and choose **Share → Copy**.
2. In Tape, click the `> paste a youtube link or playlist` box (or press `a`), paste and press Enter.
3. Press ▶ or click a track.

Private playlists can't be read. Set the playlist to **Unlisted** (only people with the link can
see it). Liked videos and Watch later are always private, so copy those songs into an Unlisted
playlist.

### Keys (while the panel is focused)

| Key | Does |
| --- | --- |
| `space` | play / pause |
| `n` `p` | next / previous |
| `←` `→` | seek 10 s |
| `+` `-` | volume |
| `d` | video / ascii / dots |
| `c` | colour on / off |
| `s` `r` | shuffle / loop |
| `a` | paste a link |
| `?` | help |

Anywhere in Orca: `Ctrl+Alt+Shift+P` plays or pauses and `Ctrl+Alt+Shift+N` skips
(`Cmd` instead of `Ctrl` on macOS).

## If YouTube says "not a bot"

YouTube sometimes refuses yt-dlp on a connection it does not trust. Tape tells you, stops instead of skipping through your tape, and offers a **browser login** box. It is off until you pick a browser you are already signed in to; yt-dlp then reads that browser's YouTube cookies on your machine. Tape never stores or sends them. On Linux, Chrome-family browsers also need `python3-secretstorage` (Tape shows the command). Firefox does not.

## Cost

Audio is one `mpv` process (about 70 MB). The video only runs while the panel is visible: one
small `ffmpeg` decode at 15 fps (a few percent of one core). Close the panel and only the music is
left running.

## Privacy

Tape asks Orca for:

- its own storage, for your tapes;
- read access to workspaces and agents, for the "elsewhere" list;
- permission to focus a workspace, when you click an agent there.

It sends nothing anywhere except to YouTube, through yt-dlp and mpv, for the songs you play.

## Develop

```sh
node dev/server.mjs          # the panel in a browser at http://127.0.0.1:8770
orca plugin dev load .       # or load it straight into Orca
```

`engine/` has no Orca code in it. The dev server and the Orca worker (`worker/main.mjs`) both
drive it.

## License

MIT. Includes JetBrains Mono (SIL Open Font License, see `ui/fonts/OFL.txt`), and Preact (MIT) with htm (Apache-2.0) in `ui/vendor/`.
