# Example project: Steps at dusk

A Voltaflora project document. A project holds one patch and one sketch, in that order, and
loading it replaces the session.

The fenced block is the whole document. Lines that start with `#` are comments, which the reader
skips. [agent-guide.md](agent-guide.md) specifies the format and
[agent-reference.md](agent-reference.md) lists every module.

```voltaflora
Voltaflora project 1 "Steps at dusk"

# Output level of the whole session, from 0 to 1.
Master volume 0.6

# The patch: a triangle oscillator shaped by an envelope. Rack commands follow until Sketch.
Patch "Lantern"
Voices 4
Add osc as lead
Set lead.Wave to Tri
# Without "as", a module is named after its code: env and vca.
Add env
Add vca
# Pitch tunes the oscillator. Gate runs the envelope. The envelope opens the amplifier.
Connect note.Pitch to lead.Pitch
Connect note.Gate to env.Gate
Connect lead.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
# Harder notes play louder. The base level leaves room for the mapping.
Map note.Velocity to vca.Level by 0.55
Set vca.Level to 0.35

# The sketch: timing, melody, drums and scratchpad. Music commands follow from here.
Sketch "Dusk"
Bars 2
Tempo 110
Meter 4/4
Swing "16th swing" at 56

# Melody. The order gives one pattern number per bar, so both bars play pattern 1.
Instrument order 1 1
# Times and lengths count sixteenth notes from the start of the bar. A 4/4 bar holds 16.
Pattern 1
Play D3 at 0 for 3 velocity 0.84 accent
Play A3 at 3 for 1 velocity 0.56 staccato
Play C4 at 6 for 2 velocity 0.7
# The slide holds the pitch for half the note, then falls two semitones.
Play F4 at 9 for 5 velocity 0.68 with {"slides":[[0.5,0],[1,-2]]}

# Drums. Each pad has a sound and a step grid.
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16
# Bar 1 plays beat 1 and bar 2 plays beat 2. Beat numbers are separate from pattern numbers.
Drum order 1 2
Beat 1
Hits 1 at 0 6 10
Hits 2 at 4 12
Hits 3 at 2 6 10 14
Beat 2
Hits 1 at 0 7 10
Hits 2 at 4 12
Hits 3 at 2 6 10
# One hat hit with its own settings: quieter, 85% likely, played as three quick repeats.
Hit 3 at 14 velocity 0.6 chance 85 ratchets 3

# The scratchpad is a separate one-bar loop for auditioning the sound.
Scratchpad
Play D3 at 0 for 6
Play A3 at 8 for 6
```
