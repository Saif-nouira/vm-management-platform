# Architecture

## Users and operations

The platform has one kind of user: an administrator working on the computer that runs VMware Workstation. They create,
list, edit, start, stop and delete Ubuntu 22.04 VMs.

## Components

```mermaid
flowchart LR
  B[Browser] -->|localhost:8090| F
  subgraph D[Docker Desktop]
    F[frontend<br>nginx] -->|/api| K[backend<br>Node.js]
    K -.->|demo mode| M[(simulated VMs)]
  end
  subgraph W[Windows host]
    K -->|HTTP and token<br>port 9797| A[VMware agent<br>Node.js]
    A --> R[vmrun]
    A --> V[vmware-vdiskmanager]
    A --> X[.vmx files]
    R --> VM[Ubuntu 22.04 VMs]
  end
```

| Component | Role |
|---|---|
| frontend | Serves the page and forwards `/api` to the backend. |
| backend | Validates requests, then passes them to the simulated VMs or to the agent. |
| agent | Validates again, then runs VMware's command-line tools. |

### Why an agent?

`vmrun.exe` is a Windows program that controls VMware on the same computer. A Linux container cannot run it. The agent is the
smallest part that has to stay outside Docker.

## How each operation uses VMware

| Operation | Method |
|---|---|
| List | `vmrun list` for running VMs, `.vmx` and `.vmdk` files for settings and disk size |
| Create from template | `vmrun clone` (linked or full), then sets CPU and memory in the `.vmx` file |
| Create from image | `vmware-vdiskmanager -c`, then writes a new `.vmx` file with the ISO attached |
| Edit CPU or memory | Changes `numvcpus`, `cpuid.coresPerSocket` and `memsize` in the `.vmx` file |
| Enlarge disk | `vmware-vdiskmanager -x` |
| Start, shut down, reboot, suspend, power off | `vmrun start`, `stop soft`, `reset soft`, `suspend`, `stop hard` |
| Delete | `vmrun deleteVM` |

## API

Requests that change something need the headers `Content-Type: application/json` and `X-Requested-With: vm-platform`.

| Request | Body | Result |
|---|---|---|
| `GET /api/health` | | Mode, limits, and whether the template and image are ready |
| `GET /api/vms` | | All managed VMs |
| `POST /api/vms` | `name`, `cpu`, `memoryMb`, `diskGb`, `source` (`template` or `iso`) | The new VM |
| `PATCH /api/vms/{name}` | `cpu`, `memoryMb` or `diskGb` | The changed VM |
| `POST /api/vms/{name}/power` | `action`: `start`, `shutdown`, `reboot`, `suspend` or `poweroff` | The VM in its new state |
| `DELETE /api/vms/{name}` | `confirmName` | The name of the deleted VM |

Errors look like this:

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Some values are not valid. Correct them and try again.", "fields": { "cpu": "Enter a value from 1 to 8." } } }
```

## Safety choices

- Commands run without a shell and names are limited to letters, digits and hyphens, so a name cannot add a command or leave the VM folder.
- Only VMs created by the platform are managed. Each one is marked with a `vm-platform.json` file.
- Two operations on the same VM cannot run at once.
- A failed creation removes its partial files.
- Changes are refused while VMware holds a lock on the VM.
- Shut down and reboot first ask `vmcli` whether VMware Tools is running in the VM. Without it, `vmrun` waits for minutes instead of reporting an error.
