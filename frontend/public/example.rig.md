# Example dynamic rig: Signal Basin

A Voltaflora project document with a dynamic modular rig. It pairs a two-instrument live stage
with unloaded bench parts, named transitions, full states, orthogonal cues, and a reversible
layer.

The rig follows the modular-first philosophy:

1. Modulate inside a single voice first (`rig.A` shapes drive, filter cutoff, and envelope decay
   without recompiling DSP).
2. Shift the live rig second (tempo, transpose, authored patterns, and mixer sends/faders).
3. Hot-swap from the `Bench` third (an alternate FM bell voice, stereo tape delay, and chase beat
   when a slot genuinely needs a different circuit or rhythm).

The fenced block is the whole document. Lines that start with `#` are comments, which the reader
skips. [agent-guide.md](agent-guide.md) specifies the format and
[agent-reference.md](agent-reference.md) lists every module.

```voltaflora
Voltaflora project 1 "Signal Basin"

# Overall output level and two playable instruments on the live stage.
Master volume 0.65
Instruments 2

# Instrument 1: one expressive synth voice whose macros morph from calm to aggressive.
Patch "Pulse Synth"
Voices 4
Add macro as rig
Configure rig.names ["Hardness","Space","Movement","Color"]
Set rig.A to 0.25
Set rig.B to 0.4
Add osc as lead
Set lead.Wave to Saw
Add drive as grit
Set grit.Type to Overdrive
Set grit.Drive to 0.12
Set grit.Tone to 0.6
Set grit.Mix to 100%
Add filter as tone
Set tone.Cutoff to 680 Hz
Set tone.Res to 0.24
Add env as ampEnv
Set ampEnv.Attack to 12 ms
Set ampEnv.Decay to 280 ms
Set ampEnv.Sustain to 42%
Set ampEnv.Release to 360 ms
Add vca as amp
Set amp.Level to 0.48
Connect note.Pitch to lead.Pitch
Connect note.Gate to ampEnv.Gate
Connect lead.Out to grit.In
Connect grit.Mono to tone.In
Connect tone.Out to amp.In
Connect ampEnv.Env to amp.CV
Connect amp.Out to instrument

# Tier 1 modulation: one macro drives saturation, brightness, and tail length smoothly.
Map rig.A to grit.Drive by 0.62 with {"slew":60}
Map rig.A to tone.Cutoff by 0.48 with {"slew":60}
Map rig.A to ampEnv.Decay by 0.35 with {"slew":80}
Map rig.B to ampEnv.Release by 0.32 with {"slew":120}
Map note.Velocity to amp.Level by 0.28

# Shared Send A reverb. Raising rig.B or strips.MainSendA sends more signal into Send A.
Send A
Add reverb as hall in A
Set hall.Decay to 3.2 s
Set hall.Damp to 0.45
Set hall.Mix to 100%
Set strips.MainSendA to 28%
Connect Ain.Stereo to hall.In
Connect hall.Out to Aout.In
Map rig.B to strips.MainSendA by 0.42 with {"slew":120}

# Instrument 2: monophonic sub-bass whose filter cutoff (2/low.Cutoff) opens under intensity.
Instrument 2 "Sub Bass"
Voices 1
Add osc as sub
Set sub.Wave to Saw
Add filter as low
Set low.Cutoff to 380 Hz
Set low.Res to 0.18
Add env as bassEnv
Set bassEnv.Attack to 6 ms
Set bassEnv.Decay to 240 ms
Set bassEnv.Sustain to 55%
Set bassEnv.Release to 180 ms
Add vca as bassAmp
Set bassAmp.Level to 0.56
Connect note.Pitch to sub.Pitch
Connect note.Gate to bassEnv.Gate
Connect sub.Out to low.In
Connect low.Out to bassAmp.In
Connect bassEnv.Env to bassAmp.CV
Connect bassAmp.Out to instrument

# Base arrangement: two authored patterns per instrument and two drum beats.
Sketch "Overworld"
Bars 2
Tempo 108
Meter 4/4
Loop bars 1 to 2

Notes "Pulse Synth"
Instrument order 1 2
Pattern 1
Play D4 at 0 for 3 velocity 0.78
Play A3 at 4 for 3 velocity 0.68
Play F4 at 8 for 4 velocity 0.82
Play E4 at 12 for 3 velocity 0.72
Pattern 2
Play D4 at 0 for 2 velocity 0.86 accent
Play F4 at 2 for 2 velocity 0.76
Play A4 at 4 for 2 velocity 0.9 accent
Play G4 at 6 for 2 velocity 0.74
Play F4 at 8 for 2 velocity 0.84
Play E4 at 10 for 2 velocity 0.72
Play C4 at 12 for 2 velocity 0.8
Play A3 at 14 for 2 velocity 0.7

Instrument 2 notes
Instrument order 1 2
Pattern 1
Play D2 at 0 for 7 velocity 0.84
Play C2 at 8 for 7 velocity 0.78
Pattern 2
Play D2 at 0 for 2 velocity 0.88 accent
Play D2 at 2 for 2 velocity 0.72
Play F2 at 4 for 2 velocity 0.82
Play D2 at 6 for 2 velocity 0.7
Play C2 at 8 for 2 velocity 0.86 accent
Play C2 at 10 for 2 velocity 0.72
Play A1 at 12 for 2 velocity 0.84
Play C2 at 14 for 2 velocity 0.76

Drums "Pulse Kit"
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16
Pad 4 plays clap on 1/16 with {"level":0.65}
Drum order 1 2
Beat 1
Hits 1 at 0 10
Hits 2 at 4 12
Hits 3 at 2 6 10 14
Beat 2
Hits 1 at 0 6 10
Hits 2 at 4 12
Hits 3 at 0 2 4 6 8 10 12 14
Hit 4 at 12 velocity 0.7

# Bench: unloaded components ready to hot-swap onto the stage. Omit the Voltaflora header.
# Keep the same "rig" macro ID so rig.A and rig.B continue modulating the voice after a swap.
Bench patch "bell_lead"
Voices 4
Add macro as rig
Configure rig.names ["Hardness","Space","Movement","Color"]
Set rig.A to 0.25
Set rig.B to 0.4
Add complex as bell
Set bell.Ratio to 2
Set bell.Index to 0.45
Add env as strike
Set strike.Attack to 3 ms
Set strike.Decay to 340 ms
Set strike.Sustain to 16%
Set strike.Release to 480 ms
Add vca as amp
Set amp.Level to 0.52
Connect note.Pitch to bell.Pitch
Connect note.Gate to strike.Gate
Connect bell.Out to amp.In
Connect strike.Env to amp.CV
Connect amp.Out to instrument
Map rig.A to bell.Index by 0.32 with {"slew":60}
Map rig.B to strike.Release by 0.35 with {"slew":120}
Map note.Velocity to bell.Index by 0.18

Bench fx "dub_delay"
Add delay as echo
Configure echo.sync true
Set echo.Type to Tape
Set echo.Division to 1/8.
Set echo.DivisionR to 1/4
Set echo.Feedback to 52%
Set echo.Tone to 4200 Hz
Set echo.Mix to 100%
Connect fxin.Stereo to echo.In
Connect echo.Pair to fxout.In

Bench drums "chase_beat"
Bars 2
Meter 4/4
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16
Pad 4 plays clap on 1/16 with {"level":0.72}
Drum order 1 2
Beat 1
Hits 1 at 0 4 8 12
Hits 2 at 4 12
Hits 3 at 0 2 4 6 8 10 12 14
Beat 2
Hits 1 at 0 4 8 10 12
Hits 2 at 4 12
Hit 2 at 15 velocity 0.6 ratchets 3 roll build
Hits 3 at 0 2 4 6 8 10 12 14
Hits 4 at 4 12

# Transitions: one smooth bar-quantized morph and one staggered multi-bar escalation.
Transition "smooth" {"quantize":"bar","fade":0.6}
Transition "staged_combat" {"quantize":"bar","fade":0.5,"steps":[{"atBar":0,"apply":["set","fxA"],"fade":0.8},{"atBar":1,"apply":["drums","tempo"],"fade":0.6,"quantize":"bar"},{"atBar":2,"apply":["inst1","inst2"],"fade":0.8,"quantize":"bar"}]}

# Full States: clean resets to a complete mood. "$base" returns a slot to the base project.
State "explore" {"transition":"smooth","tempo":104,"loop":[1,2],"inst":{"1":{"patch":"$base","pattern":[1,1]},"2":{"pattern":[1,1]}},"drums":{"beat":"$base","pattern":[1,1]},"fx":{"A":"$base"},"set":{"rig.A":0.2,"rig.B":0.45,"strips.DrumsVol":0.36,"2/low.Cutoff":0.32}}
State "combat" {"transition":"staged_combat","tempo":128,"loop":[1,2],"inst":{"1":{"patch":"$base","pattern":[2,2]},"2":{"pattern":[2,2]}},"drums":{"beat":"chase_beat"},"fx":{"A":"dub_delay"},"set":{"rig.A":0.86,"rig.B":0.22,"strips.DrumsVol":0.54,"2/low.Cutoff":0.74}}

# Orthogonal partial Cues: layer targeted deltas on top of whichever state is active.
Cue "tension_up" {"transition":"smooth","tempo":118,"transpose":2,"inst":{"1":{"pattern":2}},"set":{"rig.A":0.68,"2/low.Cutoff":0.58}}
Cue "crystal_solo" {"transition":"smooth","inst":{"1":{"patch":"bell_lead"}},"set":{"strips.MainSendA":0.55}}

# Reversible Layer: toggle on for an environmental condition, toggle off to restore underneath.
Layer "submerged" {"fade":0.6,"fx":{"A":"dub_delay"},"set":{"rig.A":0.08,"rig.B":0.85,"2/low.Cutoff":0.16,"strips.MainSendA":0.62}}
```
