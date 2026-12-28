# Playing and patching

[Voltaflora](../README.md) · [Engine guide](architecture.md)

## Choose what repeats

| Goal | Control | What changes |
| --- | --- | --- |
| Hear one combination of instruments and drums | Select a bar and enable **Loop bar** | Playback follows that bar across all instrument rows and drums. Disable it to restore the previous loop range. |
| Audition the focused instrument with different notes | Enable **Scratchpad** in the footer | Solo-auditions the focused instrument (`1..4`) on a one-bar phrase with its own automation while silencing drums and other instruments. |
| Make the rhythm or pitch generator part of the sound | Add a sequencer in **Rack** | Its clock, outputs and modulation are part of the patch. Try a Cartesian sequencer with separate clocks for the two axes. |

### Make a variation

Each cell in the pattern strip refers to a pattern in its own row. Two melody cells marked **1** share edits. Drum pattern **1** is independent of melody pattern **1**.

To change just the second appearance, select its cell and choose **Duplicate** before editing. Shift-click a cell or choose **×** to clear that occurrence. Empty trailing bars disappear automatically. Clicking the bar number removes the entire column across both rows.

| Gesture | Piano roll | Drums |
| --- | --- | --- |
| Click empty space | Add a note | Add a hit |
| Click an event | Select the note | Select the hit |
| Shift-click an event | Remove the note | Remove the hit |
| Right-drag vertically | Adjust velocity | Adjust the active Velocity, Chance, Ratchets or Nudge value |
| Shift-drag from empty space | Select a group | Erase across steps |

Drag a note's right edge to another key for a slide. Use Ctrl-click or Command-click to toggle individual notes in a selection. The transport's swing setting affects both rows.

## Write a patch as text

Paste this into **Files → Agent text**, choose **Review import**, and check the destination. Play a few notes with different velocities.

```text
Voltaflora patch 1 "Touch"
Voices 4
Add osc as lead
Set lead.Wave to Tri
Add env
Set env.Release to 350 ms
Add vca
Set vca.Level to 0.25
Connect note.Pitch to lead.Pitch
Connect note.Gate to env.Gate
Connect lead.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
Map note.Velocity to vca.Level by 0.65
```

Follow one note through the patch. Pitch tunes the oscillator. Gate stays high while the note is held, then falls to start the envelope's release. A Trigger gives a brief pulse at the start, useful for resetting a sequencer or striking a resonator. The envelope shapes the amplifier. Velocity changes its level because the last line explicitly maps it there.

Try replacing the last line with `Map note.Velocity to env.Release by 0.25`. Harder notes now ring longer. The amount is a fraction of the knob's travel. It does not add 0.25 milliseconds.

### Edit the same connections visually

- Drag a knob up or right to raise it, down or left to lower it. Hold Shift for fine adjustment, or double-click to return to the default. Faders follow vertical movement only. With a control focused, arrow keys step it, Shift makes the step finer, Page Up and Page Down take larger steps, and Home and End go to the limits.
- Drag an output to a socket for a cable, or to a knob for a modulation route. Drag the colored arc to change depth and right-click it to shape the response.
- Hover a cable to inspect the live signal. Right-click to branch or disconnect. Drag a processor's title onto a cable to insert it.
- Solid cables carry voices. Dashed cables carry a shared signal. Click a striped bundle to inspect its individual note signals. Escape regroups them.
- Minimize a module to keep its plugs visible. Collapse a section to hide its wiring. Both keep the audio running.

### Share compositional sends across 1–4 instruments

A session starts with one instrument and can add or duplicate up to **4 instruments** (`+` in the Rack tabs or Sequence pattern strip). Each instrument has its own full synthesis rack, A/B variation bank, mixer strip (**Vol**, **Pan**, **M**, **S**, and post-fader **Send A/B/C**), newest-held Note input signals (`mainHeld` and `inst2Held..inst4Held`), and 16-slot pattern row.

**Effect sends** (`Send A/B/C`) and the **Mixer** belong to the composition rather than to an individual instrument patch. Add a send, put Reverb between its input and **OUT**, and set Mix to 100%, then turn up the send on any instrument or Drums. If an instrument needs its own dedicated delay or distortion, insert that processor inline inside the instrument rack before **OUT**.

Each drum pad can run a sampler or a different patch. Pads sum into the kit bus, which feeds the Drums strip directly when the bus is empty. If one pad is silent, audition that pad, check its trigger connection and output, then check the kit bus and Drums fader.

### Automate a phrase

Right-click a rack knob and choose **Automate**, or select a target in **Sequence → Automation**. Select a range on the ruler and draw a curve, or arm the lane and move the knob during playback. **Repeat** links copies through the end. **Detach** lets one copy diverge. Ctrl+D duplicates into the next range.

Automation supplies the starting knob position over time. Modulation then moves it further. If a velocity mapping seems to stop working at the top of a sweep, lower the automation peak to leave room for the mapping.

## Choose the right file

| Load | What it replaces |
| --- | --- |
| Project | Entire session, including 1–4 instruments, A/B banks, compositional sends/mixer, kit, sequence, scratchpad and master volume |
| Patch into an instrument | That instrument's synthesis graph, voice settings, modulation and rack automation, preserving compositional sends and mixer strips |
| Patch into a pad | That pad's sound, preserving its beat and mix controls |
| Kit | Pad sounds, balance, choke groups and kit bus |
| Sequence | All instrument pattern rows, drums, scratchpad and timing (auto-creating missing instrument slots up to 4) |
| Notes or Drums | One musical row on the selected instrument or drums, keeping other rows and current meter |

A project file can also supply individual parts. Check the import preview for the destination and what will be replaced. For a portable backup, download the full project before experimenting with imports.
