# Interface mock-up

One page shows everything. Forms open in a dialog above it.

```
 Virtual machines                                              [ Create VM ]
 3 in total, 1 powered on, 1 suspended

 Name                Status          CPU      Memory   Disk    Actions
 ---------------------------------------------------------------------------
 database            ○ Powered off   4 cores  4 GB     60 GB   [Start] [Edit] [Delete]
 Ubuntu 22.04 LTS
 ---------------------------------------------------------------------------
 web-server          ● Powered on    2 cores  2 GB     25 GB   [Shut down] [Reboot] [Suspend]
 Ubuntu 22.04 LTS                                              [Power off] [Edit] [Delete]
```

```
 +- Create VM -----------------------------------+    +- Delete database? -------------------+
 | Name        [ web-server-1                  ] |    | The VM and its disk are deleted      |
 | CPU cores   Memory (GB)   Disk (GB)           |    | permanently. This cannot be undone.  |
 | [ 2      ]  [ 2        ]  [ 20     ]          |    | Type database to confirm             |
 | Ubuntu 22.04 LTS from                         |    | [                                  ] |
 |  (o) Template    ( ) Installation image       |    |              [Cancel]  [Delete VM]   |
 |                      [Cancel]  [Create VM]    |    +--------------------------------------+
 +-----------------------------------------------+
```

- Only the power actions that suit the VM's state are shown.
- Errors appear next to the field they concern.
- “Power off” and “Delete” ask for confirmation. Delete also needs the VM's name.
- On a phone, each row becomes a card.
