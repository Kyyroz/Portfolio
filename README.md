# Kriss Shrestha — space portfolio

Astro + TypeScript static portfolio with a persistent Three.js universe, Markdown project content, and a plain accessible project list.

## Local development

```bash
npm install
npm run dev       # http://localhost:4321
npm run check     # TypeScript + Astro diagnostics
npm run build     # static site in dist/
npm run preview   # preview the built site
```

## Adding a project

Add a Markdown file to `src/content/projects/`. The filename becomes the URL slug (`/projects/<filename>/`) and the body generated in the universe. Required frontmatter:

```yaml
title: Project name
summary: One or two sentences.
order: 4
bodyType: nebula # nebula | ringed-planet | star-system
repo: https://github.com/...
stack: [React, Node.js]
problem: ...
built: ...
learned: ...
screenshots: [] # optional: [{ src, alt, caption? }]
links: []       # optional: [{ label, href }]
fork: false     # optional
```

Contact details, the intro line, and menu links live in `src/data/site.ts`. Drop your own photo at `public/images/portrait.jpg` (or `.png`/`.webp`) to show it on `/about/`. Palette and typography live in `src/styles/global.css` (Palette B — Spiral Arm).

## Deployment

Static output (`dist/`), configured for Vercel in `vercel.json`. Import the GitHub repository in Vercel with the Astro preset; no environment variables are required.

Keep secrets out of the repository: `.env`, `.env.*`, and `.vercel/` are ignored in `.gitignore`.
