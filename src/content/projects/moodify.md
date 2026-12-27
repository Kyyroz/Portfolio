---
title: Moodify
summary: "Lo-fi AI mood-based music recommendation app. Describe your vibe and get real YouTube Music tracks — no manual searching."
order: 1
bodyType: nebula
repo: https://github.com/Kyyroz/Moodify
fork: true
stack:
  - React 19
  - React Router 7
  - Vite
  - Node.js
  - Express
  - MongoDB
  - Google Gemini
  - YouTube Music API
  - Google OAuth
problem: "Finding music that fits a mood usually means searching and picking tracks by hand. Moodify starts from a plain-language mood description instead."
built: "A React 19 + Vite frontend with React Router 7, backed by Node.js/Express and MongoDB with Mongoose. Google OAuth 2.0 (Passport.js + JWT) handles auth; Google Gemini (gemini-2.0-flash) turns a mood description into recommendations; YouTube Music via ytmusicapi (with a yt-dlp fallback) provides real tracks. Includes playlists, saved/Liked Songs, stream URLs, and keyboard playback shortcuts (Space, left/right arrow to seek). Playback state persists in localStorage across refreshes."
learned: "Areas covered: full-stack JavaScript across React and Express, MongoDB schemas, OAuth + JWT authentication, and bridging a Python music-API service with a Node backend. The README documents local setup with Google OAuth credentials, a Gemini API key, and YouTube Music browser cookies."
screenshots:
  - src: https://raw.githubusercontent.com/Kyyroz/Moodify/main/MOO.png
    alt: "Moodify preview image from the repository"
    caption: "Image from the Moodify repository."
links: []
---

The repository includes a Dockerfile and docker-compose setup, a documented REST API for moods, playlists, tracks, and auth, and a breakdown of the client/server folder structure.
