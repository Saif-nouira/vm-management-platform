# Demonstration and manual test

About five minutes. Start the platform first (see the [README](../README.md)) and open <http://localhost:8090>.
The template must be ready for a quick demonstration with real VMs.

| # | Do this | Expected result |
|---|---|---|
| 1 | Open the page | The managed VMs are listed with their status |
| 2 | Select **Create VM**, enter the name `a b`, and submit | An error appears under the name |
| 3 | Enter `demo-vm`, 2 cores, 2 GB, 20 GB, and submit | `demo-vm` appears as powered off |
| 4 | Create `demo-vm` again | “A VM … already exists” |
| 5 | Edit `demo-vm` to 3 cores and 3 GB | The list shows the new values |
| 6 | Start `demo-vm` | The status becomes powered on |
| 7 | Select **Edit** while it runs | The fields are locked, and the page explains why |
| 8 | Reboot it (with real VMs, wait about 30 seconds for Ubuntu to start) | It stays powered on |
| 9 | Shut it down (with real VMs, wait again) | The status becomes powered off |
| 10 | Select **Delete** and type a wrong name | The delete button stays disabled |
| 11 | Type `demo-vm` and confirm | The VM disappears from the list |

With real VMs, also show that VMware agrees, using the folder where VMware is installed:

```powershell
& "C:\Program Files\VMware\VMware Workstation\vmrun.exe" -T ws list
```
