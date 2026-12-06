# Build Overview

How Orchestrator is installed, built and served, and what it depends on.

- [scripts, toolchain, Figma Make](scripts-and-toolchain.md) -- package scripts, pinned Node and pnpm, Figma Make scripts, native module build
- [dependencies, versions, programs](dependencies.md) -- every package with its range and lock, and the outside programs it runs
- [vite config, plugins, TypeScript](vite-config.md) -- dev server, build and plugin settings, site configuration, compiler options
- [desktop app, packaging](desktop-app.md) -- the desktop app: its server, the login shell's environment, the window, the installers, the icon and the ad-hoc signature
- [Windows app, installer](windows-app.md) -- what runs on Windows, what is left off for now, and SmartScreen
- [download site, Vercel, releases](download-site.md) -- the static page the app is downloaded from, its links to GitHub Releases, deploying it
