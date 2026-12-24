# Prepare VMware

## 1. Install VMware Workstation Pro

Download it from the [Broadcom Support Portal](https://support.broadcom.com/) with a free Broadcom account. It is free to use and needs
no licence key. Do not use installers from other websites.

Docker Desktop can stay installed. VMware Workstation works alongside it.

## 2. Get Ubuntu 22.04

Download an Ubuntu 22.04 LTS image from [releases.ubuntu.com/22.04](https://releases.ubuntu.com/22.04/). The server image needs less disk and memory
than the desktop one. Set its path in `.env`:

```
ISO_PATH=C:\Users\you\Downloads\ubuntu-22.04.5-live-server-amd64.iso
```

This is enough to create VMs from the installation image. You install Ubuntu in each of them by hand.

## 3. Prepare a template (recommended)

With a template, new VMs are ready to use in seconds.

1. In VMware, create a VM named `ubuntu-2204-template` with a 20 GB disk, and install Ubuntu 22.04 in it.
   Keep it outside the `VM_ROOT` folder.
2. In Ubuntu, install VMware Tools. The platform needs it to shut down and reboot cleanly.

   ```bash
   sudo apt update && sudo apt install -y open-vm-tools
   ```

3. Clear the machine's identity, so that clones do not share a network identity, then shut down:

   ```bash
   sudo truncate -s 0 /etc/machine-id
   sudo poweroff
   ```

4. In VMware, choose **VM > Snapshot > Take Snapshot** and name it `base`.
5. Close the template's tab in VMware, and never start or delete the template again. Linked clones depend on it.
6. Set its path in `.env`:

   ```
   TEMPLATE_VMX=C:\Users\you\Documents\Virtual Machines\ubuntu-2204-template\ubuntu-2204-template.vmx
   ```

## 4. Check the setup

```powershell
npm run agent
```

The agent should report that VMware was found and that the template or the image is ready.
