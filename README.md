# BioPrintOS

> An open-source PrusaSlicer-based workflow manager for bioprinting scaffolds

**BioPrintOS** is a web-based tool that wraps PrusaSlicer's CLI into a bioprinting-focused interface. Upload your STL, configure scaffold parameters, assign tools, define per-layer behaviors, post-process the G-code, and send it directly to your printer — all from a single local app.

Built by a 3D printing and DIY enthusiast, for researchers, makers, and anyone experimenting with multi-material bioprinting at home or in the lab.

> [!WARNING]
> **This project is a Work in Progress and is not production-ready.**
> The software has not been use to print on a real printer yet. G-code output may contain errors. Do not use this to drive an actual print without carefully reviewing every output file first. Use at your own risk.

---

![main image](images/main.gif)

---

## Why BioPrintOS?

PrusaSlicer is a powerful slicer, but it was not designed with bioprinting in mind. BioPrintOS adds the layer on top that bioprinting workflows need:

- **Multi-tool scaffolding** — assign different extruders or dispenser tools to specific layer ranges with independent parameters.
- **Pore injection** — automatically inject material dispensing commands into infill gaps for hydrogel or bioink deposition.
- **Photocuring** — insert UV/light curing sequences between layers on configurable patterns.
- **Layer groups** — split a print into zones, each with its own speed, infill density, pattern, and tool assignment.
- **Live print control** — connect to your printer via serial or Klipper/Moonraker and drive it directly from the app.
- **G-code viewer** — interactive 3D visualization of the sliced result before you print, with per-tool and per-role color coding.

---

## Features

- **STL upload & 3D viewer** — load your model, position, rotate, and scale it visually before slicing.
- **Scaffold configuration** — full control over layer height, perimeters, infill density and pattern, print speed, and more — exposed through a clean UI backed by PrusaSlicer profiles.
- **Layer groups** — define layer ranges with independent configs. Each group can override any parameter and assign a different tool.
- **Tool manager** — define extruders and dispensers (thermoplastic, hydrogel, UV) with firmware indices, offsets, temperatures, and toolchange macros.
- **Printer profiles** — save and switch between printer definitions (bed size, extruder count, G-code flavor).
- **G-code post-processor** — applies pore injection and photocuring commands on top of the sliced output.
- **SSE streaming** — slicing progress is streamed in real time to the browser.
- **Live print panel** — connect to a printer via USB serial or network (Klipper/Moonraker), load the sliced G-code, and control the print (start, pause, resume, stop, step) from the app.
- **No database** — all state is stored in plain JSON files. No setup, no migrations.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.11+, FastAPI, Uvicorn, Pydantic, Shapely |
| Frontend | HTML5, Tailwind CSS (CDN), Vanilla JS (ES6 modules) |
| 3D Viewer | Three.js 0.160 — OrbitControls, STLLoader, TransformControls |
| Slicer engine | PrusaSlicer CLI (external dependency) |
| Persistence | JSON files (no database) |

---

## Prerequisites

Before installing BioPrintOS, you need two programs on your machine: **Python** and **PrusaSlicer**. Follow both sections below before moving on to Installation.

---

### 1. Python 3.11 or newer

#### Step 1 — Download Python

Go to **[python.org/downloads](https://www.python.org/downloads/)** and click the yellow **"Download Python 3.x.x"** button.

#### Step 2 — Run the installer

> [!IMPORTANT]
> On the **first screen** of the installer, check **"Add python.exe to PATH"** before clicking anything else. If you skip this, Python will not be found from the terminal.

```
┌─────────────────────────────────────────────┐
│  Install Python 3.x.x                       │
│                                             │
│  [ ] Use admin privileges when installing  │
│  [x] Add python.exe to PATH   <-- CHECK     │
│                                             │
│           [ Install Now ]                  │
└─────────────────────────────────────────────┘
```

#### Step 3 — Verify the installation

Open **Command Prompt**: press `Win + R`, type `cmd`, press Enter. Then run:

```cmd
python --version
```

Expected output:

```
Python 3.13.1
```

> If you see `'python' is not recognized`, close and reopen the terminal and try again. If it still fails, the PATH checkbox was not checked — reinstall Python and make sure to check it.

---

### 2. PrusaSlicer

BioPrintOS calls PrusaSlicer as a command-line tool to slice your STL files. It must be installed and reachable from the terminal.

#### Step 1 — Download PrusaSlicer

Go to the **[PrusaSlicer releases page](https://github.com/prusa3d/PrusaSlicer/releases)** on GitHub. Under the latest release, expand **Assets** and download the Windows installer (the `.exe` file).

#### Step 2 — Run the installer

Install with the default settings. The default installation path is:

```
C:\Program Files\Prusa3D\PrusaSlicer\
```

Take note of this path — you will need it in the next step.

#### Step 3 — Add PrusaSlicer to PATH

PrusaSlicer does not add itself to PATH automatically. You need to do this once:

1. Press `Win + S` and search for **"Edit the system environment variables"**. Click it.
2. In the window that opens, click **"Environment Variables..."** (bottom right).
3. In the top half ("User variables"), find the row named **Path** and double-click it.
4. Click **New** and paste the PrusaSlicer folder path:
   ```
   C:\Program Files\Prusa3D\PrusaSlicer
   ```
   > This is the **folder**, not the `.exe` file. Do not include the filename.
5. Click **OK** on all open windows to save.

#### Step 4 — Verify PrusaSlicer

Close and reopen Command Prompt, then run:

```cmd
prusa-slicer-console --version
```

Expected output:

```
PrusaSlicer-2.x.x based on Slic3r ...
```

> If you see `'prusa-slicer-console' is not recognized`, the path in Step 3 is wrong. Make sure the folder you added actually contains a file named `prusa-slicer-console.exe`. If your installation is in a different folder, adjust the path accordingly.

---

## Installation

> [!NOTE]
> Complete both sections of **Prerequisites** above before continuing.

### Step 1 — Download BioPrintOS

If you have Git installed:

```cmd
git clone https://github.com/<your-username>/BioPrintOS.git
cd BioPrintOS
```

Otherwise, click **Code → Download ZIP** on GitHub, extract it, and open the extracted folder.

---

### Step 2 — First-time setup

Open **Command Prompt inside the BioPrintOS folder**:

1. Open the BioPrintOS folder in File Explorer.
2. Click the address bar at the top of the window, type `cmd`, and press Enter.

A Command Prompt will open already in the right folder. Now run these two commands, one at a time:

```cmd
python -m venv .venv
```

```cmd
.venv\Scripts\pip install -e .
```

The second command downloads and installs all dependencies. It may take a minute. You should see lines like `Successfully installed fastapi uvicorn ...` at the end.

> You only need to do this once. From now on, just use `start.bat`.

---

### Step 3 — Launch the app

**Double-click `start.bat`** in the BioPrintOS folder.

A terminal window will open and you will see:

```
Iniciando BioPrintOS...
INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
```

Open your browser and go to **[http://127.0.0.1:8000](http://127.0.0.1:8000)**.

> **Keep the terminal open** while using the app — closing it stops the server. To stop BioPrintOS, press `Ctrl + C` in the terminal or just close the window.

---

### Alternative: manual launch from Command Prompt

If `start.bat` does not work, you can launch manually:

```cmd
.venv\Scripts\activate.bat
python -m bioprintos.main
```

### Alternative: manual launch from PowerShell

```powershell
# Run once to allow local scripts (if you have not done this before)
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned

# Then each time
.venv\Scripts\Activate.ps1
python -m bioprintos.main
```

---

## Troubleshooting

### `'python' is not recognized`

Python is not in your PATH. Reinstall Python from [python.org](https://www.python.org/downloads/) and make sure to check **"Add python.exe to PATH"** on the first screen of the installer.

---

### `ModuleNotFoundError: No module named 'uvicorn'` (or `serial`, `httpx`, etc.)

The dependencies are not installed in the active Python environment. Run the setup command again from the BioPrintOS folder:

```cmd
.venv\Scripts\pip install -e .
```

If the error persists, delete the `.venv` folder and repeat Step 2 of the installation from scratch.

---

### `'prusa-slicer-console' is not recognized`

PrusaSlicer is not in your PATH. Follow the [PrusaSlicer PATH instructions](#step-3--add-prusaslicer-to-path) in the Prerequisites section. After saving, close and reopen all terminal windows — changes to PATH only take effect in new terminals.

---

### PowerShell: `cannot be loaded because running scripts is disabled`

Run this once in PowerShell, then try again:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

---

### The browser shows "connection refused" or the page does not load

The server is not running. Make sure the terminal launched by `start.bat` is still open and shows the `Uvicorn running on http://127.0.0.1:8000` line. If `start.bat` closes immediately, launch it from Command Prompt to see the error message:

```cmd
cd C:\path\to\BioPrintOS
start.bat
```

---

## Quick Start

1. **Upload an STL** — drag and drop your scaffold model onto the viewer.
2. **Configure the scaffold** — set layer height, infill density, pattern, and base print speed.
3. **Define tools** — add your extruders and dispensers in the Tools panel.
4. **Create layer groups** *(optional)* — assign different tools and parameters to specific layer ranges.
5. **Slice** — hit the Slice button and watch the progress stream in real time.
6. **Preview the G-code** — inspect the result in the 3D viewer with per-tool color coding.
7. **Print** — download the G-code or send it directly to your printer from the Live panel.

---

## Project Structure

```
BioPrintOS/
├── bioprintos/
│   ├── api.py              # FastAPI routes
│   ├── core.py             # Global paths and exceptions
│   ├── gcode.py            # G-code parser, writer, post-processor
│   ├── geometry.py         # Infill algorithms and pore detection
│   ├── live_manager.py     # Serial / Moonraker print controller
│   ├── main.py             # Entry point
│   ├── managers.py         # In-memory state + JSON persistence
│   ├── models.py           # Pydantic domain models
│   ├── slicer.py           # PrusaSlicer CLI wrapper
│   ├── profiles/           # PrusaSlicer .ini base profiles
│   └── frontend/           # HTML + JS single-page app
├── projects/
│   ├── .scaffolds/         # Scaffold configs (JSON)
│   ├── .state/             # Persisted groups, tools, printers (JSON)
│   └── uploads/            # User-uploaded STL files
├── start.bat               # Windows launcher (double-click to run)
└── pyproject.toml
```

---

## Roadmap

BioPrintOS is under active development. Planned and in-progress work:

### Done
- [x] STL upload and interactive 3D viewer (position, rotate, scale)
- [x] Scaffold configuration — layer height, perimeters, infill density and pattern, print speed
- [x] Layer groups — define layer ranges with independent parameter overrides
- [x] Tool manager — CRUD for extruders and dispensers with firmware index, offsets, temperatures and toolchange macros
- [~] Printer profiles — CRUD with bed size, extruder count and G-code flavor; active printer selection
- [x] PrusaSlicer CLI integration — slicing with real-time SSE progress streaming
- [x] G-code post-processor — Pore Injection and Photo-Curing command insertion
- [x] G-code 3D viewer — interactive visualization with per-tool and per-role color coding, playback and layer slider

### In Progress
- [~] Live print panel stability and error recovery
- [ ] Moonraker (Klipper network) integration testing

### Planned
- [ ] Multi-STL support — slice and align multiple models in the same print
- [ ] Segment editor — edit individual G-code segments directly in the viewer
- [ ] Bioink material library — define rheological properties and map them to tool parameters
- [ ] Automated pore geometry detection for complex infill patterns (Gyroid, Honeycomb)
- [ ] Export/import of scaffold presets
- [ ] Temperature tower and calibration print generators
- [ ] Plugin/extension system for custom post-processing steps
- [ ] Packaging for lab deployments
- [ ] Full test suite with real PrusaSlicer integration

### Ideas Under Consideration
- Support for non-PrusaSlicer backends (Cura, Slic3r)
- Web-based collaborative scaffold review

---

## Contributing

Contributions are welcome. This is a personal project in early stages, so please open an issue first to discuss what you'd like to change before submitting a pull request.

For bugs, use the issue tracker. For questions or ideas, feel free to open a discussion.

---

## License

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**.

You are free to use, study, and modify this software for personal, educational, and research purposes. If you distribute it or use it as part of a service, you must release your modifications under the same license.

**Commercial use is not permitted without explicit written permission from the author.**

See the [LICENSE](LICENSE) file for full terms.

---

## Author

Made with curiosity and a lot of failed prints by **Juan Carlos** — 3D printing enthusiast and DIY tinkerer.