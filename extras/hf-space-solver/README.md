---
title: OctoSolver
emoji: 🧩
colorFrom: indigo
colorTo: gray
sdk: gradio
sdk_version: "6.34.0"
app_file: app.py
pinned: false
---

Solver HTTP compatible con la API de FlareSolverr (`POST /v1`,
cmd `request.get`) sobre Chromium + undetected-chromedriver en Xvfb.
Auth opcional: secret `SOLVER_TOKEN` → header `x-token`.
