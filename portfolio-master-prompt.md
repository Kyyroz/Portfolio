# Master brief: finish and elevate my space portfolio

You are a senior Three.js creative developer and designer. This is an existing Astro + Three.js + GSAP static site. Improve it, do not rebuild it.

## Ground rules
- Read all of src/ first. Report how it works, the cause of each bug below, and your plan. No code until I approve
- Do ONE phase at a time and wait for my approval
- Keep the current home page layout, typography, colours and text: I like them
- Never invent facts about me or my projects. Ask if something is missing
- Never claim something works unless you tested it. Tell me what you could not test

## About me
- Kriss Shrestha, passionate about space
- +2 completed at Gandaki Boarding School (GBS)
- Currently studying Computer Engineering at Himalaya College of Engineering (IOE affiliated)
- Skills: Python, JavaScript, React, Node.js, MongoDB, plus others you find in my projects (confirm with me)
- Projects: Moodify (keep the note that it is a fork of a training project), Student Management System, Solar System Animation (Blender)

## Phase 1: Fix bugs
- Big Bang does not play: it goes straight to the clusters
- "Browse the project list" and "Next project" do nothing
- Make sure all scripts still work after in-site page transitions

## Phase 2: Big Bang
- One tap, click or Enter starts it (no long hold). Plays on every fresh load of Home, with Skip and Replay
- First-person: I am inside it. One bright flash (no strobing), shockwave, particles rushing toward and past the screen, then cooling into clusters in about 3s
- Reduced motion: gentle fade and expand

## Phase 3: Particles and interaction
- GPU simulation; many more fine, soft, round particles with varied size and colour. Start near 200k on desktop, 50k on phones, auto-adjusting
- No trails, ribbons or streak lines following clicks or the mouse (brief motion blur during the Big Bang is fine)
- Click a cluster: dramatic dive zoom into its project page
- Press and drag a cluster (over 5px): a light source appears at its centre, follows my pointer, and the particles follow with weight, swirl and settle
- Smooth zoom with momentum

## Phase 4: Projects page as a "star atlas"
- One screen per project, smooth scrolling with gentle snapping
- Moodify: pulsar with equalizer-like rings. Student Management: star with Students, Courses, Subjects moons. Solar System: miniature orbiting system
- Screenshot or video in a tilting frame (/public/images/projects/, placeholder if missing)

## Phase 5: Project pages as a "mission log"
- No blurred boxes. Large type on open space with a soft gradient for readability
- Chapters: Mission, Build, Systems, Arrival. The 3D object changes with each
- Line-by-line reveals, labelled side dots, warp jump to the next project

## Phase 6: Other pages
- About: my photo (/public/images/kriss.jpg) revealed inside an eclipse ring, with skills as an interactive constellation
- Timeline: a flight between two waypoints, GBS then Himalaya College
- Contact: a signal beacon with copy-email and social links. Ask me for the addresses
- Page changes feel like one camera flight (about 1s) with animated text and menu

## Quality, every phase
- Smooth on a mid-range phone, keyboard accessible, works without WebGL (plain text fallback)
- No student ID or private details on the site
- Run the build, check console errors, list what I should test, suggest a commit message
