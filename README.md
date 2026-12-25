# VM Management Platform

A web platform for creating and managing Ubuntu 22.04 virtual machines on VMware Workstation.

![The list of virtual machines](docs/screenshot.png)

An administrator can:

- create a VM from an Ubuntu 22.04 template or installation image
- see every managed VM with its operating system, CPU, memory, disk and status
- change CPU, memory and disk size
- start, shut down, reboot, suspend and power off a VM
- delete a VM after typing its name

## How it works

```
Browser ──> frontend (nginx, Docker) ──> backend (Node.js API, Docker)
                                              │
                                              ▼
                         VMware agent (Node.js, on Windows) ──> vmrun ──> VMware Workstation
```

Docker runs the web application only. It does not create or manage VMs. A container cannot start Windows
programs, so a small agent runs on the Windows host and calls VMware's own tools, `vmrun` and
`vmware-vdiskmanager`. See [docs/architecture.md](docs/architecture.md) for details.

The backend has two modes:

| `VM_PROVIDER` | What it does |
|---|---|
| `mock` (default) | Simulated VMs. Try the interface without VMware. |
| `vmware` | Real VMs, through the agent. |

## Prerequisites

- Windows 10 or 11 with [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- For real VMs:
  - VMware Workstation Pro
  - [Node.js](https://nodejs.org/) 20.12 or later, to run the agent
  - an Ubuntu 22.04 installation image, or a prepared template
  - about 40 GB of free disk space

There are no npm packages to install.

## Quick start with simulated VMs

```powershell
docker compose up --build -d
```

Open <http://localhost:8090>. To stop the platform:

```powershell
docker compose down
```

## Use real VMware VMs

1. Install VMware Workstation and prepare Ubuntu 22.04. Follow [docs/vmware-setup.md](docs/vmware-setup.md).

2. Create the `.env` file. The script adds a random token and looks for VMware and an Ubuntu image:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
   ```

3. In `.env`, set `VM_PROVIDER=vmware`. Set `TEMPLATE_VMX` or `ISO_PATH` if the script did not.

4. Start the agent, and keep its window open:

   ```powershell
   npm run agent
   ```

5. In a second window, start the platform:

   ```powershell
   docker compose up --build -d
   ```

6. Open <http://localhost:8090>. The “Demo mode” message should be gone.

After any change to `.env`, restart the agent and run `docker compose up -d` again.

## Configuration

All settings are in `.env`, which Git ignores. [.env.example](.env.example) describes each one.

| Setting | Default | Meaning |
|---|---|---|
| `VM_PROVIDER` | `mock` | `mock` or `vmware` |
| `WEB_PORT` | `8090` | Port of the web page |
| `AGENT_TOKEN` | none | Secret shared by the backend and the agent |
| `AGENT_PORT` | `9797` | Port of the agent on the Windows host |
| `VMWARE_DIR` | detected | Folder holding `vmrun.exe` |
| `VM_ROOT` | `%USERPROFILE%\VM-Platform\vms` | Where new VMs are stored |
| `TEMPLATE_VMX` | none | `.vmx` file of the template VM |
| `TEMPLATE_SNAPSHOT` | `base` | Snapshot that new VMs are cloned from |
| `ISO_PATH` | none | Ubuntu 22.04 installation image |
| `VM_START_MODE` | `auto` | `auto`, `gui` or `nogui` |
| `MAX_CPU`, `MAX_MEMORY_MB`, `MAX_DISK_GB` | `8`, `16384`, `200` | Largest values allowed |

## What can be changed, and when

| Setting | VM powered off | VM powered on or suspended |
|---|---|---|
| CPU | Yes | No. The platform changes the VM's configuration file, which VMware reads at power on. |
| Memory | Yes | No, for the same reason. |
| Disk size | Larger only | No. The disk is in use. |
| Name | No | No. The name is also the VM's folder. |

VMware cannot enlarge the disk of a linked clone or of a VM with snapshots. The platform makes a linked clone when
you ask for the same disk size as the template, which takes seconds. For a larger disk it makes a full clone. VMware then
copies and rewrites the whole disk, which takes several minutes and needs up to twice its size in free space. After enlarging a disk,
extend the partition inside Ubuntu to use the new space.

“Shut down” and “Reboot” ask Ubuntu to stop cleanly, which needs `open-vm-tools` in the VM. “Power off” works without it.

## Test the VM operations

Run the automated tests (Node.js only; Docker and VMware are not needed):

```powershell
npm test
```

They cover validation, the API, and the agent against a stand-in for VMware's tools. To check the operations by hand,
follow [docs/demo.md](docs/demo.md), which also works in demo mode.

## Security

- The web page and the agent listen on this computer only.
- **There is no login.** Anyone using this computer can manage the VMs. Add authentication before opening the platform to a network.
- The agent requires a secret token and checks every request again.
- The platform manages only the VMs it created. Other VMs are not listed or changed.
- `.env` holds the token. Never commit it.

## Problems and solutions

| Message | What to do |
|---|---|
| The VMware agent is not reachable | Run `npm run agent` on the Windows host. |
| The VMware agent rejected the token | Restart both the agent and the containers, so that they read the same `.env`. |
| Port 8090 is not available | Set another `WEB_PORT` in `.env`. |
| VMware Workstation was not found | Install it, or set `VMWARE_DIR`. |
| The template is not ready | Check `TEMPLATE_VMX`, and that the template has a snapshot named `base`. |
| VMware Tools is not running | Wait for Ubuntu to finish starting (often under a minute), or run `sudo apt install open-vm-tools` in the VM. |
| The VM is open in VMware Workstation | Close its tab in VMware, then try again. |

## Project structure

```
├── frontend/            Web page and nginx configuration
├── backend/             API, simulated VMs and agent client
├── agent/               VMware agent for the Windows host
├── shared/              Validation rules and HTTP code used by both
├── scripts/setup.ps1    Creates .env
├── docs/                Architecture, mock-up, VMware setup, demonstration
├── Dockerfile           Builds the backend and frontend images
├── docker-compose.yml   Runs both services
└── .env.example         Describes every setting
```
