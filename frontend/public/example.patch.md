# Example patch: Copper Rain

A Voltaflora patch document: a velocity-sensitive struck voice with a dark stereo tail. The signal
path is bell -> tone -> amp -> instrument, and send A feeds a reverb.

The fenced block is the whole document. Lines that start with `#` are comments, which the reader
skips. [agent-guide.md](agent-guide.md) specifies the format and
[agent-reference.md](agent-reference.md) lists every module.

```voltaflora
Voltaflora patch 1 "Copper Rain"

# Polyphony: up to four notes at once.
Voices 4

# Sound source: an FM oscillator pair. Ratio 2 runs the modulator at twice the note's
# frequency. Index sets how strongly it bends the carrier.
Add complex as bell
Set bell.Ratio to 2
Set bell.Index to 0.36

# Envelope: a fast strike that falls to a low sustain and rings out after release.
# Gain starts low so the velocity mapping below has room to raise it.
Add env as strike
Set strike.Attack to 3 ms
Set strike.Decay to 370 ms
Set strike.Sustain to 14%
Set strike.Release to 530 ms
Set strike.Gain to 0.22

# Filter and amplifier. Controls that are not set keep their defaults.
Add filter as tone
Set tone.Cutoff to 1400 Hz
Set tone.Res to 0.27
Add vca as amp
Set amp.Level to 0.72

# Wiring. Each input takes one wire, and the output type must suit the input.
# Pitch tunes the bell. Gate runs the envelope. The envelope opens the amplifier.
Connect note.Pitch to bell.Pitch
Connect note.Gate to strike.Gate
Connect bell.Out to tone.In
Connect tone.Out to amp.In
Connect strike.Env to amp.CV
# One wire to instrument carries the voice to the mixer.
Connect amp.Out to instrument

# Modulation. The depth after "by" is a fraction of the control's travel, from -1 to 1.
# Harder notes play louder and brighter. Accented notes open the filter.
Map note.Velocity to strike.Gain by 0.78
Map note.Velocity to bell.Index by 0.13
Map note.Accent to tone.Cutoff by 0.21

# Reverb on send A. The effect is fully wet and the send amount sets its share of the mix.
Send A
Add reverb as hall in A
Set hall.Decay to 3.4 s
Set hall.Mix to 100%
Set strips.MainSendA to 24%
Connect Ain.Stereo to hall.In
Connect hall.Out to Aout.In
```
