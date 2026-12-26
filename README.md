# FACEIT Add-on

A Chrome/Chromium browser extension that enhances your FACEIT gaming experience with match notifications, automatic match acceptance, and opponent analysis for Counter-Strike 2.

## Features

- **Custom Audio Alert**: Upload your own MP3 (up to 7 seconds) to play when a match is found
- **Auto-Accept Matches**: Automatically accepts match invitations so you never miss a game
- **Match History vs Opponents**: See your win/loss record against each opponent in the current match, with links to previous match rooms
- **Max Skill Level**: Displays the highest FACEIT level each opponent has ever reached
- **Suspicious Steam Comments**: Scans opponent Steam profiles for comments containing keywords like "-rep", "wall", "hack", "cheat"
- **Hide Ads**: Removes ad placements from FACEIT pages, keeping them hidden through page resizes and re-renders

All features can be individually toggled on or off from the extension popup.

## Installation

Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/faceit-add-on/gmpbgomjfgehibpdgbohjhiihohchhhk).

## Configuration

Click the extension icon in your browser toolbar to open settings. From there you can:

- Toggle each feature on or off
- Upload a custom MP3 alert sound (max 7 seconds), preview it, or remove it

## Privacy & Data Usage

- All data processing happens locally in your browser
- API calls are made directly to FACEIT and Steam — no data passes through any third-party server
- Only your extension settings are stored, locally in your browser
- See the full [Privacy Policy](PRIVACY.md)

## Limitations

- Steam profile analysis depends on the opponent's Steam profile privacy settings
- Match history is based on your most recent 1000 matches

## Disclaimer

This extension is not officially affiliated with FACEIT. Use in accordance with FACEIT's terms of service.
