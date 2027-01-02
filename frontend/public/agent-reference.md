# Voltaflora 1 reference for agents

<!-- Generated from the module registry by frontend/src/documents/agentReference.ts. Run `make reference` after changing a module. -->

This file lists every Voltaflora module with its sockets, controls and options, followed by the
rate names, the music names and the sample banks. [agent-guide.md](agent-guide.md) specifies the
commands that use them. Read the guide first, then look up each module and name you use here.

## Reading an entry

A heading gives the module code and, in parentheses, the name the app shows. Write the code in
`Add`. Copy codes, sockets, controls and options letter for letter.

- **Inputs** lists each input socket with the signal types it accepts, separated by `|`. An
  input takes one wire.
- **Outputs** lists each output socket with its type. An output feeds any number of wires.
- **Unpatched** lists the inputs that rest at a value other than 0 while no wire reaches them.
- The control table lists what `Set`, `Map` and `Automate` address.
  - **Range** is the accepted range. A unit after it may follow the number in `Set`, as in
    `3 ms`. A range written `0..1 or 0%..100%` takes the fraction or the percentage.
  - **Default** is the value a control holds without a `Set` line.
  - **Values** names the choices, which `Set` takes by index or by name, and marks the controls
    that take whole numbers.
- The option table lists what `Configure` sets on that module. Every module also takes `scope`,
  `desc` (free-text subtitle up to 40 characters) and `comp` (parent `compin` id for 2D grouping).
- A sequencer has a second table for the settings inside its `seq` option.

## Modules by purpose

| Purpose | Modules |
| --- | --- |
| Sound sources | osc, osc3, complex, noise, terrain, mycelium, excite, distortion, vector, additive, formant, chordvoice, subharm, wavetable, reed, fluid |
| Resonators | string, cavity, membrane, exciter, resonator, tract |
| Samples & drums | sampler, kick, snare, metal, crash |
| Tone & dynamics | filter, envfilter, stereofilter, lpg, fold, drive, amp, eq, compressor, vca, envvca |
| Effects | reverb, shimmer, convolver, clouds, chorus, ensemble, flanger, phaser, tremolo, rotary, wah, pitchshift, freqshift, ringmod, vocoder, specmorph, tape, bitcrush, corrupt, resbank, trancegate, stutter, scratch, delay |
| Modulation | env, slope, lfo, fadelfo, mseg, macro, chaos, stochastic, hold, slew, map |
| Sequencing | stepseq, cvseq, cartesian, arp, seqswitch, allocator |
| Timing & gates | busclock, divider, eu, turing, dejavu, bernoulli, burst, glitch, edge, triggermerge, cmp, gateselect |
| Notes & pitch | clip, quant, pitchselect, p2cv, freq, hzpitch, event, eventmap, unpack, chordread |
| Voices | spread, voicecount, collect, stereosum, voicesum, voiceselect, voicereduce, gatereduce |
| Mix & routing | bus, compin, compout, mix, stereo, split, out, cvselect, unitdelay, notes |
| Analysis | scope, buffer, spectrum, band |

## Sound sources

### osc (Oscillator)

Audio oscillator. Unpatched Pitch defaults to C3. FM spans one octave.

- Inputs: Pitch (pitch), FM (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Wave | 0..3 | 1 (Saw) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Tune | -24..24 st | 0 | whole numbers |
| Fine | -100..100 ct | 3 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| local | `{"count":1..8,"cents":0..100}`, unison inside the module | off |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### osc3 (3x Oscillator)

Three pre-summed oscillators with independent wave, semitone tuning, fine detune and mix level. Supports analog drift and local unison.

- Inputs: Pitch (pitch), FM (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Wave1 | 0..3 | 1 (Saw) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Tune1 | -24..24 st | 0 | whole numbers |
| Fine1 | -100..100 ct | 0 |  |
| Level1 | 0..1 or 0%..100% | 0.7 |  |
| Wave2 | 0..3 | 1 (Saw) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Tune2 | -24..24 st | 0 | whole numbers |
| Fine2 | -100..100 ct | 7 |  |
| Level2 | 0..1 or 0%..100% | 0.5 |  |
| Wave3 | 0..3 | 2 (Square) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Tune3 | -24..24 st | -12 | whole numbers |
| Fine3 | -100..100 ct | -5 |  |
| Level3 | 0..1 or 0%..100% | 0.35 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| local | `{"count":1..8,"cents":0..100}`, unison inside the module | off |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### complex (Duplex)

Two oscillators. A bipolar modulator drives the carrier frequency through zero. Blend the folded and clean carrier.

- Inputs: Pitch (pitch), FM (audio|cv|velocity|gate|trigger), Sync (trigger|gate)
- Outputs: Out (audio), Mod (audio), Raw (audio)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Ratio | 0.125..8 | 2 |  |
| Index | 0..5 | 0.68 |  |
| Fold | 1..8 | 1.45 |  |
| Blend | 0..1 or 0%..100% | 0.72 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| carrier | "Sine", "Triangle", "Saw", "Square" | `"Sine"` |
| modWave | "Sine", "Triangle", "Saw", "Square" | `"Sine"` |
| topology | "Through-zero", "Phase", "Exponential" | `"Phase"` |
| back | -3..3 | `0` |
| tune | -24..24 semitones | `0` |
| modTune | -24..24 semitones | `0` |
| local | `{"count":1..8,"cents":0..100}`, unison inside the module | off |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### noise (Noise)

White noise generator.

- Inputs: none
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Level | 0..1 or 0%..100% | 0.5 |  |

### terrain (Canopy)

Wave-terrain oscillator. Scan a contour with a pitched ellipse. X and Y offset its center. Relief warps the surface.

- Inputs: Pitch (pitch), X (cv|audio), Y (cv|audio)
- Outputs: Out (audio), Xpos (cv), Ypos (cv)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Radius | 0.02..0.96 | 0.42 |  |
| Tilt | 0.05..1 | 0.57 |  |
| Relief | 0..6 | 1.4 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| local | `{"count":1..8,"cents":0..100}`, unison inside the module | off |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### mycelium (Mycelium)

32 locally coupled oscillators. Voices accepts a Voice Exciter bank starting at East. Draw links, disturb individual phases and listen to a neighborhood. Order measures phase coherence.

- Inputs: Pitch (pitch), Disturb (audio|cv|velocity|gate|trigger), Inject (audio|cv|velocity|gate|trigger), Voices (excitation)
- Outputs: Out (audio), Tap (audio), East (audio), West (audio), Order (cv)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Scatter | 0..2 oct | 0.61 |  |
| Couple | 0..140 Hz | 23 |  |
| Pull | 0..1 or 0%..100% | 0.32 |  |
| Focus | 0..1 or 0%..100% | 0.23 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| edges | up to 496 links, each `[a,b]` or `[a,b,weight]`: a and b are different oscillators 0..31, weight -3..3 | a ring with 12 chords |
| pickup | 0..31, an oscillator index | `0` |
| east | 0..31, an oscillator index | `10` |
| west | 0..31, an oscillator index | `21` |
| evolve | -1..1 | `0` |
| distribute | true or false | `false` |
| tuning | object mapping an oscillator index to semitones -24..24 | `{}` |

### excite (Voice Exciter)

Send each voice to a distinct oscillator on a shared Mycelium. Patch Out to Voices.

- Inputs: In (audio)
- Outputs: Out (excitation)
- Controls: none

### distortion (Phase Distortion)

Warp the phase of a cosine through a moving breakpoint. Resonance adds a synced sweep.

- Inputs: Pitch (pitch), Sync (trigger|gate), Bend (cv), Resonance (cv)
- Outputs: Out (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -36..36 st | 0 |  |
| Bend | 0..1 or 0%..100% | 0.32 |  |
| Resonance | 0..1 or 0%..100% | 0.2 |  |
| Sweep | 1..16 | 4 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### vector (Vector)

Four band-limited waveform choices at each corner. Drag the XY pad or patch both axes.

- Inputs: Pitch (pitch), Sync (trigger|gate), X (cv), Y (cv)
- Outputs: Out (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -36..36 st | 0 |  |
| X | 0..1 or 0%..100% | 0.35 |  |
| Y | 0..1 or 0%..100% | 0.28 |  |
| NW | 0..3 | 0 (Sine) | 0 Sine, 1 Triangle, 2 Saw, 3 Pulse |
| NE | 0..3 | 1 (Triangle) | 0 Sine, 1 Triangle, 2 Saw, 3 Pulse |
| SW | 0..3 | 2 (Saw) | 0 Sine, 1 Triangle, 2 Saw, 3 Pulse |
| SE | 0..3 | 3 (Pulse) | 0 Sine, 1 Triangle, 2 Saw, 3 Pulse |

| Option | Accepts | Default |
| --- | --- | --- |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### additive (Additive)

Draw up to 64 partials. Scan the spectral envelope, detune upper harmonics or shift the balance of odd and even tones.

- Inputs: Pitch (pitch), Sync (trigger|gate), Even (cv), Stretch (cv), Scan (cv)
- Outputs: Out (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -36..36 st | 0 |  |
| Partials | 1..64 | 32 | whole numbers |
| Tilt | -1..1 | 0 |  |
| Even | 0..1 or 0%..100% | 0.5 |  |
| Stretch | 0..1 or 0%..100% | 0 |  |
| Scan | 0..1 or 0%..100% | 0 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| spectrum | array of exactly 64 amplitudes 0..1, fundamental first | 1/n |

### formant (Formant)

Morph A / E / I / O / U. Three independent offsets tune the moving vowel peaks. A phase-synchronous oscillator pair tracks each formant.

- Inputs: Pitch (pitch), Sync (trigger|gate), Vowel (cv), Width (cv), Brightness (cv)
- Outputs: Out (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -36..36 st | 0 |  |
| Vowel | 0..1 or 0%..100% | 0.2 |  |
| Width | 0..1 or 0%..100% | 0.5 |  |
| Brightness | 0..1 or 0%..100% | 0.55 |  |
| F1 | -250..600 Hz | 0 |  |
| F2 | -600..1000 Hz | 0 |  |
| F3 | -1000..2500 Hz | 0 |  |

### chordvoice (Chord Voice)

Four-voice polyphonic chord oscillator with selectable chord quality, live inversions, detune and stereo spread.

- Inputs: Pitch (pitch), FM (audio|cv|pitch|gate|trigger|velocity), Quality (cv|integer)
- Outputs: Out (audio), Pair (stereo)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Quality | 0..7 | 0 (Minor) | 0 Minor, 1 Major, 2 Min7, 3 Maj7, 4 Dom7, 5 Sus2, 6 Sus4, 7 Fifth |
| Invert | 0..3 | 0 | whole numbers |
| Wave | 0..3 | 1 (Saw) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Detune | 0..40 ct | 8 |  |
| Spread | 0..1 or 0%..100% | 0.65 |  |

### subharm (Subharmonic)

Subharmonicon-style oscillator with two just-intonation subharmonic frequency dividers underneath the fundamental.

- Inputs: Pitch (pitch), FM (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio), Sub1 (audio), Sub2 (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Wave | 0..3 | 1 (Saw) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Tune | -24..24 st | 0 | whole numbers |
| Div1 | 1..16 | 3 | whole numbers |
| Div2 | 1..16 | 4 | whole numbers |
| Main | 0..1 or 0%..100% | 0.7 |  |
| Sub1 | 0..1 or 0%..100% | 0.55 |  |
| Sub2 | 0..1 or 0%..100% | 0.45 |  |

### wavetable (Wavetable Warp)

Multi-frame wavetable oscillator with continuous phase bend, asymmetric sync, fold, spectral stretch, remap and audio-rate PM.

- Inputs: Pitch (pitch), FM (audio|cv|pitch|gate|trigger|velocity), Sync (trigger|gate), Frame (cv), Warp (cv)
- Outputs: Out (audio)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -36..36 st | 0 |  |
| Bank | 0..5 | 0 (Analog) | 0 Analog, 1 Vocal, 2 Brass, 3 Metallic, 4 Acid, 5 Digital |
| Frame | 0..1 or 0%..100% | 0.35 |  |
| WarpMode | 0..4 | 0 (Bend) | 0 Bend, 1 AsymSync, 2 Fold, 3 Stretch, 4 Remap |
| Warp | 0..1 or 0%..100% | 0.25 |  |
| FM | 0..1 or 0%..100% | 0 |  |
| Fold | 0..1 or 0%..100% | 0 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| local | `{"count":1..8,"cents":0..100}`, unison inside the module | off |
| analog | `{"on":true|false,"tol":0..1,"drift":0..1,"warmth":0..1}`, analog circuit emulation | off |

### reed (Nonlinear Reed)

Physically inspired vibrating lip/brass and single-reed oscillator coupled to an acoustic bore. Push Pressure, Tension and Overblow past stability for brassy barks, growls and split tones.

- Inputs: Pitch (pitch), Gate (gate|trigger), Pressure (cv|velocity), Tension (cv), Feedback (audio)
- Outputs: Out (audio), Lip (audio)
- Unpatched: Pitch 53 (F3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Mode | 0..1 | 0 (Lip) | 0 Lip, 1 Reed |
| Pressure | 0..1 or 0%..100% | 0.58 |  |
| Tension | 0..1 or 0%..100% | 0.48 |  |
| Aperture | 0..1 or 0%..100% | 0.42 |  |
| Stiffness | 0..1 or 0%..100% | 0.35 |  |
| Overblow | 0..1 or 0%..100% | 0.3 |  |
| Turbulence | 0..1 or 0%..100% | 0.16 |  |
| Coupling | 0..1 or 0%..100% | 0.68 |  |

### fluid (Fluid Exciter)

Procedural liquid, bubble and turbulent airflow exciter. Models Minnaert rising-chirp bubbles, viscous flow and obstructed suction sputtering.

- Inputs: Gate (gate|trigger), Trigger (trigger|gate), Pressure (cv|velocity), Flow (cv)
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Pressure | 0..1 or 0%..100% | 0.55 |  |
| Flow | 0..1 or 0%..100% | 0.5 |  |
| Viscosity | 0..1 or 0%..100% | 0.4 |  |
| Aeration | 0..1 or 0%..100% | 0.52 |  |
| Bubble | 0..1 or 0%..100% | 0.48 |  |
| Obstruct | 0..1 or 0%..100% | 0.32 |  |
| Seed | 1..65535 | 137 | whole numbers |

## Resonators

### string (String)

Fractional-delay string with a dispersive bridge. Gold marks the pluck, blue the pickup. Physical tuning follows tension and density.

- Inputs: In (audio), Pitch (pitch), Strike (gate|trigger), Gate (gate), Velocity (velocity|cv), Tension (cv), Density (cv), Stiffness (cv), Brightness (cv), Pluck (cv), Pickup (cv), Damping (cv), Hardness (cv), Pressure (cv), Decay (cv)
- Outputs: Out (audio), Bridge (audio), Energy (cv)
- Unpatched: Pitch 48 (C3), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Tuning | 0..1 | 0 (Musical) | 0 Musical, 1 Physical |
| Drive | 0..6 | 1 |  |
| Decay | 0.04..16 s | 2.8 |  |
| Damping | 0..1 or 0%..100% | 0.35 |  |
| Tension | 0..1 or 0%..100% | 0.5 |  |
| Density | 0..1 or 0%..100% | 0.5 |  |
| Stiffness | 0..1 or 0%..100% | 0.24 |  |
| Brightness | 0..1 or 0%..100% | 0.7 |  |
| Pluck | 0..1 or 0%..100% | 0.22 |  |
| Pickup | 0..1 or 0%..100% | 0.76 |  |
| Hardness | 0..1 or 0%..100% | 0.6 |  |
| Pressure | 0..1 or 0%..100% | 0.55 |  |
| Type | 0..6 | 1 (Pick) | 0 Impulse, 1 Pick, 2 Hammer, 3 Noise, 4 Friction, 5 Breath, 6 Bow |

### cavity (Cavity)

Closed or open air column, Helmholtz bottle or box. Switch to Physical for dimensions to set the fundamental. Feed In or strike the body.

- Inputs: In (audio), Pitch (pitch), Strike (gate|trigger), Gate (gate), Velocity (velocity|cv), Length (cv), Diameter (cv), Volume (cv), Aperture (cv), Absorption (cv), Position (cv), Turbulence (cv), Damping (cv), Hardness (cv), Pressure (cv), Decay (cv)
- Outputs: Out (audio), Bridge (audio), Energy (cv)
- Unpatched: Pitch 48 (C3), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Tuning | 0..1 | 0 (Musical) | 0 Musical, 1 Physical |
| Drive | 0..6 | 1 |  |
| Decay | 0.04..16 s | 2.8 |  |
| Damping | 0..1 or 0%..100% | 0.35 |  |
| Geometry | 0..3 | 0 (Closed) | 0 Closed, 1 Open, 2 Bottle, 3 Box |
| Length | 0..1 or 0%..100% | 0.3 |  |
| Diameter | 0..1 or 0%..100% | 0.24 |  |
| Volume | 0..1 or 0%..100% | 0.27 |  |
| Aperture | 0..1 or 0%..100% | 0.55 |  |
| Absorption | 0..1 or 0%..100% | 0.32 |  |
| Position | 0..1 or 0%..100% | 0.29 |  |
| Turbulence | 0..1 or 0%..100% | 0.08 |  |
| Hardness | 0..1 or 0%..100% | 0.6 |  |
| Pressure | 0..1 or 0%..100% | 0.55 |  |
| Type | 0..6 | 2 (Hammer) | 0 Impulse, 1 Pick, 2 Hammer, 3 Noise, 4 Friction, 5 Breath, 6 Bow |

### membrane (Membrane)

Twelve modes of a circular or rectangular skin. Strike near the center or edge. Physical tuning follows mass, rim and tension.

- Inputs: In (audio), Pitch (pitch), Strike (gate|trigger), Gate (gate), Velocity (velocity|cv), Aspect (cv), Tension (cv), Mass (cv), Rim (cv), Spread (cv), Position (cv), Damping (cv), Hardness (cv), Pressure (cv), Decay (cv)
- Outputs: Out (audio), Bridge (audio), Energy (cv)
- Unpatched: Pitch 48 (C3), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Tuning | 0..1 | 0 (Musical) | 0 Musical, 1 Physical |
| Drive | 0..6 | 1 |  |
| Decay | 0.04..16 s | 2.8 |  |
| Damping | 0..1 or 0%..100% | 0.35 |  |
| Shape | 0..1 | 0 (Round) | 0 Round, 1 Rectangle |
| Aspect | 0..1 or 0%..100% | 0.38 |  |
| Tension | 0..1 or 0%..100% | 0.5 |  |
| Mass | 0..1 or 0%..100% | 0.5 |  |
| Rim | 0..1 or 0%..100% | 0.6 |  |
| Spread | 0..1 or 0%..100% | 0.18 |  |
| Position | 0..1 or 0%..100% | 0.31 |  |
| Hardness | 0..1 or 0%..100% | 0.6 |  |
| Pressure | 0..1 or 0%..100% | 0.55 |  |
| Type | 0..6 | 2 (Hammer) | 0 Impulse, 1 Pick, 2 Hammer, 3 Noise, 4 Friction, 5 Breath, 6 Bow |

### exciter (Exciter)

Strike a body or sustain friction, breath or bow with Gate. Patch Out into one or more audio inputs.

- Inputs: Strike (gate|trigger), Gate (gate), Velocity (velocity|cv), Hardness (cv), Pressure (cv), Roughness (cv), Feedback (audio)
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Type | 0..6 | 1 (Pick) | 0 Impulse, 1 Pick, 2 Hammer, 3 Noise, 4 Friction, 5 Breath, 6 Bow |
| Hardness | 0..1 or 0%..100% | 0.6 |  |
| Pressure | 0..1 or 0%..100% | 0.55 |  |
| Duration | 1..700 ms | 20 |  |
| Roughness | 0..1 or 0%..100% | 0.3 |  |

### resonator (Modal Resonator)

Drive four tuned modes with audio or a Strike pulse. Shape stretches harmonics toward bell-like ratios. Ring sets decay to -60 dB.

- Inputs: In (audio), Pitch (pitch), Strike (gate|trigger)
- Outputs: Out (audio)
- Unpatched: Pitch 48 (C3)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Shape | 0..1 or 0%..100% | 0.33 |  |
| Ring | 0.045..9 s | 1.45 |  |
| Damp | 0..1 or 0%..100% | 0.32 |  |
| Mix | 0..1 or 0%..100% | 0.72 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### tract (Vocal Tract)

Six-section Kelly-Lochbaum acoustic waveguide vocal tract. Processes arbitrary audio for gulping, sucking, chewing, whispering and talking brass articulation.

- Inputs: In (audio), Throat (cv), Tongue (cv), Mouth (cv)
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Throat | 0..1 or 0%..100% | 0.55 |  |
| Tongue | 0..1 or 0%..100% | 0.45 |  |
| Constrict | 0..1 or 0%..100% | 0.25 |  |
| Mouth | 0..1 or 0%..100% | 0.58 |  |
| Length | 0..1 or 0%..100% | 0.45 |  |
| Breath | 0..1 or 0%..100% | 0.18 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

## Samples & drums

### sampler (Sampler)

Play a single recording, a mapped instrument or a layered drum. Select overrides zone choice. Dynamics sets velocity gain, Drive adds soft-clipped punch, and Roll shapes fast repeats like real strokes: clear attacks, damped ringing and alternating hands.

- Inputs: Trigger (trigger|gate), Gate (gate), Pitch (pitch), Velocity (velocity|cv), Start (cv), Rate (cv), Select (integer|cv)
- Outputs: Stereo (stereo), Mono (audio), Position (cv), End (trigger)
- Unpatched: Pitch 36 (C2), Velocity 1, Rate 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Start | 0..1 or 0%..100% | 0 |  |
| End | 0..1 or 0%..100% | 1 |  |
| Root | 0..127 | 36 | whole numbers |
| Fine | -100..100 ct | 0 |  |
| Attack | 0..500 ms | 0 |  |
| Release | 1..2000 ms | 45 |  |
| Gain | 0..4 | 1 |  |
| Pan | -1..1 | 0 | -1 left, 1 right |
| Mode | 0..2 | 0 | 0 play once, 1 follow Gate, 2 loop while Gate is high |
| Reverse | 0..1 | 0 | 0 off, 1 on |
| Tracking | 0..1 or 0%..100% | 1 |  |
| Dynamics | 0..1 or 0%..100% | 1 |  |
| Drive | 1..8 | 1 |  |
| Roll | 0..1 or 0%..100% | 0.7 |  |
| Blend | 0..1 or 0%..100% | 0 |  |
| Crossfade | 0..200 ms | 0 |  |
| Damper | 0..1 or 0%..100% | 0.25 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| sample | 0..7 for a built-in hit, or a bank object (see the guide, Sampler) | `0` |

### kick (Kick)

Triggered percussion voice with pitch sweep, decay, and clear, varied strokes on rolls and ratchets.

- Inputs: Trigger (trigger|gate), Pitch (pitch), Velocity (velocity|cv)
- Outputs: Out (audio)
- Unpatched: Pitch 36 (C2), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Decay | 10..1500 ms | 450 |  |
| Sweep | 0..36 st | 0 |  |
| Drive | 1..8 | 1 |  |
| Roll | 0..1 or 0%..100% | 0.7 |  |

### snare (Snare)

Triggered percussion voice with pitch sweep, decay, and clear, varied strokes on rolls and ratchets.

- Inputs: Trigger (trigger|gate), Pitch (pitch), Velocity (velocity|cv)
- Outputs: Out (audio)
- Unpatched: Pitch 36 (C2), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Decay | 10..1500 ms | 270 |  |
| Sweep | 0..36 st | 0 |  |
| Drive | 1..8 | 1 |  |
| Roll | 0..1 or 0%..100% | 0.7 |  |

### metal (Metal)

Triggered percussion voice with pitch sweep, decay, and clear, varied strokes on rolls and ratchets.

- Inputs: Trigger (trigger|gate), Pitch (pitch), Velocity (velocity|cv)
- Outputs: Out (audio)
- Unpatched: Pitch 36 (C2), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Decay | 10..1500 ms | 150 |  |
| Sweep | 0..36 st | 0 |  |
| Drive | 1..8 | 1 |  |
| Roll | 0..1 or 0%..100% | 0.7 |  |

### crash (Crash / Swell)

Metallic cymbal crash and reverse-swell riser. Raise Swell to sweep noise and shimmer into a peak; Roll keeps every stick stroke clear while repeats build the ring.

- Inputs: Trigger (trigger|gate), Pitch (pitch), Velocity (velocity|cv)
- Outputs: Out (audio)
- Unpatched: Pitch 36 (C2), Velocity 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Tune | -24..24 st | 0 |  |
| Decay | 80..5000 ms | 1400 |  |
| Swell | 0..2000 ms | 0 |  |
| Shimmer | 0..1 or 0%..100% | 0.55 |  |
| Tone | 0..1 or 0%..100% | 0.65 |  |
| Roll | 0..1 or 0%..100% | 0.7 |  |

## Tone & dynamics

### filter (Filter)

Select low, band, high, notch, peak or four-pole ladder on Out. Drive adds saturation. Bias shifts its symmetry. CV spans five octaves.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), CV (audio|cv|pitch|gate|trigger|velocity), Pitch (pitch)
- Outputs: Out (audio), High (audio), Band (audio), Notch (audio)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Cutoff | 35..16000 Hz | 730 |  |
| Res | 0..1 or 0%..100% | 0.59 |  |
| Mode | 0..5 | 0 (LP12) | 0 LP12, 1 BP12, 2 HP12, 3 Notch, 4 Peak, 5 Ladder |
| Drive | 0..1 or 0%..100% | 0 |  |
| Bias | -1..1 | 0 |  |
| Amount | 0..1 or 0%..100% | 0.68 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| analog | `{"on":true|false,"circuit":"OTA"|"Ladder"|"MS20"|"SEM","tol":0..1,"drift":0..1,"warmth":0..1,"track":0..1}`, 2x ZDF analog filter emulation | off |
| bypass | true or false | `false` |

### envfilter (Filter + Env)

Multimode filter with dedicated bipolar cutoff ADSR envelope, pitch keytracking, analog circuit emulation, and Env CV tap.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), Gate (trigger|gate), Pitch (pitch), CV (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio), Env (cv)
- Unpatched: Pitch 60 (C4)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Cutoff | 35..16000 Hz | 620 |  |
| Res | 0..1 or 0%..100% | 0.35 |  |
| Mode | 0..5 | 0 (LP12) | 0 LP12, 1 BP12, 2 HP12, 3 Notch, 4 Peak, 5 Ladder |
| EnvAmt | -1..1 or -100%..100% | 0.55 |  |
| Key | 0..1 or 0%..100% | 0.35 |  |
| Attack | 1..1500 ms | 6 |  |
| Decay | 10..2500 ms | 320 |  |
| Sustain | 0..1 or 0%..100% | 0.25 |  |
| Release | 5..3000 ms | 220 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| analog | `{"on":true|false,"circuit":"OTA"|"Ladder"|"MS20"|"SEM","tol":0..1,"drift":0..1,"warmth":0..1,"track":0..1}`, 2x ZDF analog filter emulation | off |
| bypass | true or false | `false` |

### stereofilter (Stereo filter)

Independent filters for left and right. Choose low, band, high, notch, peak or ladder. Drive and Bias shape saturation.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Cutoff | 35..16000 Hz | 730 |  |
| Res | 0..1 or 0%..100% | 0.59 |  |
| Mode | 0..5 | 0 (LP12) | 0 LP12, 1 BP12, 2 HP12, 3 Notch, 4 Peak, 5 Ladder |
| Drive | 0..1 or 0%..100% | 0 |  |
| Bias | -1..1 | 0 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| analog | `{"on":true|false,"circuit":"OTA"|"Ladder"|"MS20"|"SEM","tol":0..1,"drift":0..1,"warmth":0..1,"track":0..1}`, 2x ZDF analog filter emulation | off |
| bypass | true or false | `false` |

### lpg (Low-Pass Gate)

Buchla-style vactrol low-pass gate. Strike triggers an optical LED/LDR decay coupling amplitude and low-pass brightness.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), CV (audio|cv|pitch|gate|trigger|velocity), Strike (trigger|gate)
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Offset | 0..1 or 0%..100% | 0.06 |  |
| Decay | 20..2500 ms | 320 |  |
| Res | 0..1 or 0%..100% | 0.25 |  |
| Mode | 0..2 | 2 (Both) | 0 VCA, 1 LP, 2 Both |
| Color | 0..1 or 0%..100% | 0.48 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### fold (Wavefolder)

Dispersive wavefolder and asymmetric waveshaper. Cascaded all-pass dispersion, frequency-tilted drive, feedback and harmonic skew for elastic midrange bite.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity|stereo)
- Outputs: Out (audio), Pair (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Drive | 1..12 | 2.1 |  |
| Asym | -1..1 | 0 |  |
| Disperse | 0..1 or 0%..100% | 0 |  |
| Freq | 60..4000 Hz | 450 |  |
| Tilt | -1..1 | 0 |  |
| Feedback | -0.9..0.9 or -90%..90% | 0 |  |
| Skew | 0..1 or 0%..100% | 0 |  |
| Mix | 0..1 or 0%..100% | 0.39 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### drive (Drive)

2x-oversampled analog saturation and distortion: Tube triode, Overdrive mid-hump, Hard Distortion, and Octave Fuzz.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Type | 0..3 | 0 (Tube) | 0 Tube, 1 Overdrive, 2 Distortion, 3 Fuzz |
| Drive | 0..1 or 0%..100% | 0.42 |  |
| Tone | 0..1 or 0%..100% | 0.65 |  |
| Bias | -1..1 | 0 |  |
| Level | 0..1.5 | 0.85 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### amp (Amp & Cab)

Guitar preamp sag, 3-band tone stack, and resonant speaker cabinet voicing (1x12, 2x12, 4x12, Bass, DI).

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Cab | 0..4 | 2 (4x12) | 0 1x12, 1 2x12, 2 4x12, 3 Bass, 4 DI |
| Gain | 0..1 or 0%..100% | 0.4 |  |
| Bass | 0..1 or 0%..100% | 0.55 |  |
| Mid | 0..1 or 0%..100% | 0.5 |  |
| Treble | 0..1 or 0%..100% | 0.58 |  |
| Level | 0..1.5 | 0.85 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### eq (Parametric EQ)

Stereo high-pass filter, low shelf, sweepable Q mid bell, and high shelf.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| HPF | 20..400 Hz | 20 |  |
| Low | -12..12 dB | 0 |  |
| Mid | -12..12 dB | 0 |  |
| Freq | 200..6000 Hz | 1000 |  |
| Q | 0.4..6 | 1.2 |  |
| High | -12..12 dB | 0 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### compressor (Compressor)

Stereo VCA/Opto compressor and limiter with external Sidechain input, soft knee, makeup gain, and parallel Mix.

- Inputs: In (audio|stereo), Side (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Thresh | -48..0 dB | -16 |  |
| Ratio | 1..20 | 4 |  |
| Attack | 0.3..120 ms | 10 |  |
| Release | 15..1200 ms | 140 |  |
| Makeup | 0..24 dB | 3 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### vca (VCA)

Multiply a signal by a control signal.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), CV (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio)
- Unpatched: CV 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Level | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### envvca (Env VCA)

Amplitude ADSR envelope and VCA in one module with built-in velocity sensitivity and an Env CV output tap.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), Gate (trigger|gate), Vel (velocity|cv)
- Outputs: Out (audio), Env (cv)
- Unpatched: Vel 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Attack | 1..1500 ms | 8 |  |
| Decay | 10..2500 ms | 220 |  |
| Sustain | 0..1 or 0%..100% | 0.55 |  |
| Release | 5..3000 ms | 180 |  |
| Level | 0..1 or 0%..100% | 0.8 |  |
| VelAmt | 0..1 or 0%..100% | 0.65 |  |

## Effects

### reverb (Reverb)

Stereo diffusion and eight feedback lines. Pre sets pre-delay, Decay sets the tail in seconds.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Pre | 0..150 ms | 18 |  |
| Decay | 0.25..16 s | 2.8 |  |
| Damp | 0..1 or 0%..100% | 0.42 |  |
| Width | 0..1 or 0%..100% | 0.94 |  |
| Mix | 0..1 or 0%..100% | 0.28 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### shimmer (Shimmer Reverb)

Stereo FDN reverb with a pitch-shifted feedback tank for octave and fifth ambient shimmer tails.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Size | 0..1 or 0%..100% | 0.55 |  |
| Decay | 0.4..14 s | 4.5 |  |
| Shimmer | 0..1 or 0%..100% | 0.55 |  |
| Shift | -12..24 st | 12 | whole numbers |
| Damp | 0..1 or 0%..100% | 0.35 |  |
| Mix | 0..1 or 0%..100% | 0.48 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### convolver (Convolution)

Partitioned FFT stereo convolution reverb with physical procedural impulse responses: Spring, Plate, Room, Hall, Cathedral, and Gated.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Space | 0..5 | 3 (Hall) | 0 Spring, 1 Plate, 2 Room, 3 Hall, 4 Cathedral, 5 Gated |
| Size | 0..1 or 0%..100% | 0.58 |  |
| Pre | 0..150 ms | 14 |  |
| Damp | 0..1 or 0%..100% | 0.38 |  |
| Mix | 0..1 or 0%..100% | 0.34 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### clouds (Granular Cloud)

Resamples a rolling two-second stereo capture as overlapping grains. Density sets grain rate. Freeze holds the capture, and Position or dragging the waveform scrubs it.

- Inputs: In (audio|stereo), Freeze (trigger|gate)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Position | 0..1 or 0%..100% | 0.25 |  |
| Size | 20..400 ms | 120 |  |
| Density | 0..1 or 0%..100% | 0.72 |  |
| Pitch | -24..24 st | 0 |  |
| Spread | 0..1 or 0%..100% | 0.55 |  |
| Freeze | 0..1 | 0 | 0 off, 1 on |
| Mix | 0..1 or 0%..100% | 0.65 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### chorus (Chorus)

Two fractional delay voices per side. Width offsets the left and right modulation.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.03..8 Hz | 0.65 |  |
| Depth | 0..1 or 0%..100% | 0.46 |  |
| Width | 0..1 or 0%..100% | 0.78 |  |
| Feedback | 0..0.94 or 0%..94% | 0.1 |  |
| Mix | 0..1 or 0%..100% | 0.45 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### ensemble (BBD Ensemble)

Three-phase bucket-brigade stereo ensemble chorus inspired by classic Juno and Solina strings.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..2 | 2 (I+II) | 0 I, 1 II, 2 I+II |
| Depth | 0..1 or 0%..100% | 0.58 |  |
| Shimmer | 0..1 or 0%..100% | 0.42 |  |
| Warmth | 0..1 or 0%..100% | 0.45 |  |
| Mix | 0..1 or 0%..100% | 0.55 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### flanger (Flanger)

Short modulated stereo comb filter with bipolar jet or hollow tubular feedback.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.03..8 Hz | 0.32 |  |
| Depth | 0..1 or 0%..100% | 0.65 |  |
| Manual | 0..1 or 0%..100% | 0.22 |  |
| Feedback | -0.94..0.94 or -94%..94% | 0.58 |  |
| Width | 0..1 or 0%..100% | 0.5 |  |
| Mix | 0..1 or 0%..100% | 0.5 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### phaser (Phaser)

Six swept all-pass stages per side. Blend with the dry signal for moving notches.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.03..8 Hz | 0.34 |  |
| Center | 100..3200 Hz | 720 |  |
| Depth | 0..1 or 0%..100% | 0.72 |  |
| Feedback | 0..0.94 or 0%..94% | 0.35 |  |
| Mix | 0..1 or 0%..100% | 0.5 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### tremolo (Tremolo)

Classic amplitude tremolo, Fender-style harmonic crossover tremolo, and stereo auto-pan.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..2 | 0 (Classic) | 0 Classic, 1 Harmonic, 2 Auto-Pan |
| Rate | 0.2..24 Hz | 4.5 |  |
| Depth | 0..1 or 0%..100% | 0.68 |  |
| Spread | 0..1 or 0%..100% | 0.25 |  |
| Shape | 0..1 or 0%..100% | 0.25 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### rotary (Rotary)

True pitch vibrato and Leslie-style horn/drum rotary speaker with Doppler sweep and cabinet swirl.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..3 | 2 (Fast) | 0 Vibrato, 1 Slow, 2 Fast, 3 Twin |
| Speed | 0..1 or 0%..100% | 0.5 |  |
| Depth | 0..1 or 0%..100% | 0.65 |  |
| Drive | 0..1 or 0%..100% | 0.22 |  |
| Mix | 0..1 or 0%..100% | 0.85 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### wah (Auto-Wah)

Envelope-following and pedal-swept resonant wah filter. Patch CV to sweep manually or raise Sens for dynamic funk quack.

- Inputs: In (audio|stereo), CV (cv|audio|velocity)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..2 | 0 (Up) | 0 Up, 1 Down, 2 Pedal |
| Pedal | 0..1 or 0%..100% | 0.35 |  |
| Sens | 0..1 or 0%..100% | 0.62 |  |
| Q | 0..1 or 0%..100% | 0.58 |  |
| Mix | 0..1 or 0%..100% | 0.85 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### pitchshift (Pitch Shifter)

Dual-grain stereo pitch shifter and octaver. Add Sub for octave-down bass or raise Feedback for shimmer tails.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Semi | -24..24 st | 12 | whole numbers |
| Fine | -50..50 ct | 0 |  |
| Sub | 0..1 or 0%..100% | 0 |  |
| Feedback | 0..0.85 or 0%..85% | 0 |  |
| Mix | 0..1 or 0%..100% | 0.45 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### freqshift (Freq Shifter)

Single-sideband Hilbert frequency shifter with linear Hz shift, stereo Up/Down spread, and barberpole feedback.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Up (audio), Down (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Shift | -500..500 Hz | 35 |  |
| Fine | -20..20 Hz | 0 |  |
| Spread | 0..1 or 0%..100% | 0.5 |  |
| Feedback | 0..0.85 or 0%..85% | 0.2 |  |
| Mix | 0..1 or 0%..100% | 0.75 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### ringmod (Ring / Freq Shift)

Carrier ring modulator and Hilbert single-sideband frequency shifter (Up, Down, or Dual stereo opposite shifts).

- Inputs: In (audio|stereo), Carrier (audio|cv)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..3 | 0 (Ring) | 0 Ring, 1 Up, 2 Down, 3 Dual |
| Freq | 0.5..4000 Hz | 120 |  |
| Mix | 0..1 or 0%..100% | 0.65 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### vocoder (Vocoder)

12-band analog channel vocoder. Patch a synth or noise into In (carrier) and drums or voice into Mod (modulator) to imprint rhythm and formants.

- Inputs: In (audio|stereo), Mod (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Shift | -12..12 st | 0 |  |
| Release | 8..250 ms | 35 |  |
| Sizzle | 0..1 or 0%..100% | 0.25 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### specmorph (Spectral Morph)

Timbral A-to-B morpher: STFT geometric morph, formant/excitation cross-synthesis, spectral intersection, and classic resonant pitch-bridge sweep with auto peak tracking or Pitch lock.

- Inputs: A (audio|stereo), B (audio|stereo), Morph (cv|audio|velocity), Pitch (pitch)
- Outputs: Out (stereo), Mono (audio), Peak (hz)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..3 | 0 (Morph) | 0 Morph, 1 Formant, 2 Intersect, 3 Bridge |
| Morph | 0..1 or 0%..100% | 0.5 |  |
| Body | -1..1 | 0 |  |
| Tight | 0..1 or 0%..100% | 0.55 |  |
| Smooth | 0..1 or 0%..100% | 0.25 |  |
| Shift | -12..12 st | 0 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

### tape (Tape & Console)

Analog tape and console warmer with speed-tuned head bump, 2x-oversampled hysteresis saturation, HF self-erasure, and wow/flutter.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Drive | 0..1 or 0%..100% | 0.34 |  |
| Bump | 0..1 or 0%..100% | 0.3 |  |
| Speed | 0..2 | 1 (15 ips) | 0 7.5 ips, 1 15 ips, 2 30 ips |
| Flutter | 0..1 or 0%..100% | 0.16 |  |
| Glue | 0..1 or 0%..100% | 0.3 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### bitcrush (Bitcrusher)

Digital bit-depth quantization and sample-rate decimation with clock jitter and post-crush low-pass tone.

- Inputs: In (audio|stereo)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Bits | 1..16 | 6 |  |
| Rate | 200..44100 Hz | 6400 |  |
| Jitter | 0..1 or 0%..100% | 0.1 |  |
| Tone | 0..1 or 0%..100% | 0.8 |  |
| Mix | 0..1 or 0%..100% | 0.75 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### corrupt (Data Corruptor)

Seeded digital malfunction simulator: bit flips, stuck bits, packet loss and buffer underrun bursts with controllable recovery and external Trigger.

- Inputs: In (audio|stereo), Trigger (trigger|gate)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..4 | 4 (Mixed) | 0 BitFlip, 1 StuckBit, 2 PacketLoss, 3 Underrun, 4 Mixed |
| Rate | 0..1 or 0%..100% | 0.28 |  |
| Mask | 0..1 or 0%..100% | 0.55 |  |
| Burst | 2..250 ms | 28 |  |
| Recovery | 0..250 ms | 18 |  |
| Seed | 1..65535 | 137 | whole numbers |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### resbank (Morphing Resonator)

Multi-band morphing peak/notch/band filter bank and 4-line sub-50 ms saturating feedback network. Sweep Spacing, Dispersion, Coupling and Drive for wet midrange textures.

- Inputs: In (audio|stereo), Pitch (pitch)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Mode | 0..3 | 0 (Peak) | 0 Peak, 1 Notch, 2 Band, 3 Feedback |
| Freq | 25..4000 Hz | 320 |  |
| Spacing | 0..1 or 0%..100% | 0.38 |  |
| Dispersion | -1..1 | 0.15 |  |
| Resonance | 0..1 or 0%..100% | 0.62 |  |
| Coupling | 0..1 or 0%..100% | 0.4 |  |
| Drive | 0..1 or 0%..100% | 0.28 |  |
| Damp | 0..1 or 0%..100% | 0.3 |  |
| Motion | 0..1 or 0%..100% | 0.18 |  |
| Mix | 0..1 or 0%..100% | 0.8 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### trancegate (Trance Gate)

Tempo-synced 16-step rhythmic gate and stereo chopper. Draw step accents and cycle play, rest, tie, and skip.

- Inputs: In (audio|stereo), Clock (trigger|gate), Reset (trigger|gate)
- Outputs: Out (stereo), Mono (audio), Index (integer)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Attack | 1..80 ms | 6 |  |
| Release | 5..300 ms | 42 |  |
| Width | 0.05..1 or 5%..100% | 0.72 |  |
| Bounce | 0..1 or 0%..100% | 0.35 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |
| bypass | true or false | `false` |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| direction | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| length | 1..32 | `16` |
| velocity | array of up to 32 values, each 0..1 | all 0.85 |
| gate | array of up to 32 whole numbers, each 0..3 | `[1,0,1,1,0,1,1,0,1,0,1,1,0,1,0,1,1,0,1,1,0,1,1,0,1,0,1,1,0,1,0,1]` |

### stutter (Buffer Mangler)

Tempo-synced or millisecond buffer mangler and stutter looper. Rearrange slices with seeded Disorder jumps, omissions, Reverse, Span, Pitch and Retrig.

- Inputs: In (audio|stereo), Freeze (trigger|gate), Retrig (trigger|gate)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Division | 0..17 | 4 (1/16) | 0 1/32T, 1 1/32, 2 1/32., 3 1/16T, 4 1/16, 5 1/16., 6 1/8T, 7 1/8, 8 1/8., 9 1/4T, 10 1/4, 11 1/4., 12 1/2T, 13 1/2, 14 1/2., 15 1/1T, 16 1/1, 17 1/1. |
| Time | 5..500 ms | 80 |  |
| Hold | 0..1 | 0 | 0 off, 1 on |
| Span | 1..8 | 1 | whole numbers |
| Disorder | 0..1 or 0%..100% | 0 |  |
| Reverse | 0..1 or 0%..100% | 0 |  |
| Gate | 0.1..1 or 10%..100% | 0.78 |  |
| Pitch | -12..12 st | 0 | whole numbers |
| Damp | 0..1 or 0%..100% | 0.2 |  |
| Seed | 1..65535 | 137 | whole numbers |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| sync | true for note lengths (Division), false for milliseconds (Time) | `true` |
| bypass | true or false | `false` |

### scratch (DJ Scratch)

Tempo-synced time-buffer scratcher and tape-stop shaper. Run continuously in sync or patch Trigger for one-shot scratches, chirps, half-time drops and backspins.

- Inputs: In (audio|stereo), Trigger (trigger|gate)
- Outputs: Out (stereo), Mono (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Pattern | 0..5 | 0 (Baby) | 0 Baby, 1 Chirp, 2 Tape Stop, 3 Half-Time, 4 Reverse, 5 Backspin |
| Division | 0..17 | 13 (1/2) | 0 1/32T, 1 1/32, 2 1/32., 3 1/16T, 4 1/16, 5 1/16., 6 1/8T, 7 1/8, 8 1/8., 9 1/4T, 10 1/4, 11 1/4., 12 1/2T, 13 1/2, 14 1/2., 15 1/1T, 16 1/1, 17 1/1. |
| Depth | 0..1 or 0%..100% | 0.8 |  |
| Cut | 0..1 or 0%..100% | 0.25 |  |
| Tone | 0..1 or 0%..100% | 0.85 |  |
| Mix | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### delay (Delay)

Delay for mono, per-voice and stereo cables. A stereo cable gives left and right their own times, with crosstalk and ping pong. Tape and BBD bend the pitch of the repeats when the time moves. Clean never does.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity|stereo)
- Outputs: Out (audio), Pair (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Time | 10..900 ms | 345 |  |
| TimeR | 10..900 ms | 460 |  |
| Division | 0..17 | 8 (1/8.) | 0 1/32T, 1 1/32, 2 1/32., 3 1/16T, 4 1/16, 5 1/16., 6 1/8T, 7 1/8, 8 1/8., 9 1/4T, 10 1/4, 11 1/4., 12 1/2T, 13 1/2, 14 1/2., 15 1/1T, 16 1/1, 17 1/1. |
| DivisionR | 0..17 | 10 (1/4) | 0 1/32T, 1 1/32, 2 1/32., 3 1/16T, 4 1/16, 5 1/16., 6 1/8T, 7 1/8, 8 1/8., 9 1/4T, 10 1/4, 11 1/4., 12 1/2T, 13 1/2, 14 1/2., 15 1/1T, 16 1/1, 17 1/1. |
| Feedback | 0..1 or 0%..100% | 0.39 |  |
| Cross | 0..1 or 0%..100% | 0.7 |  |
| PingPong | 0..1 | 0 | 0 off, 1 on |
| Tone | 150..20000 Hz | 20000 |  |
| Mix | 0..1 or 0%..100% | 0.24 |  |
| Type | 0..2 | 0 (Clean) | 0 Clean, 1 Tape, 2 BBD |
| Age | 0..1 or 0%..100% | 0.42 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| sync | true for note lengths (Division), false for milliseconds (Time) | `false` |
| mode | "Auto", "Linked", "Split"; Auto gives left and right their own times while a stereo cable feeds In, Linked keeps one time, Split always has two | `"Auto"` |
| bypass | true or false | `false` |

## Modulation

### env (Envelope)

Gate-controlled ADSR. Gain is sampled at the rising edge. To control level with velocity, set Gain to zero and map Velocity at full depth.

- Inputs: Gate (trigger|gate)
- Outputs: Env (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Attack | 1..400 ms | 4 |  |
| Decay | 10..1000 ms | 175 |  |
| Sustain | 0..1 or 0%..100% | 0.34 |  |
| Release | 5..1000 ms | 100 |  |
| Gain | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| contour | 0.5, 1, 2 or 4 | `1` |

### slope (Function)

Trigger a rise and fall, enable Cycle for an LFO, or slew In while idle. EOR and EOC pulse at the peak and end.

- Inputs: Trig (gate|trigger), In (cv|velocity|gate|trigger|audio)
- Outputs: Out (cv), Inv (cv), EOR (trigger), EOC (trigger)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rise | 0.5..8000 ms | 35 |  |
| Fall | 0.5..8000 ms | 375 |  |
| Bend | -1..1 | 0 |  |
| Cycle | 0..1 | 0 | 0 off, 1 on |

### lfo (Orbit LFO)

Draw a repeating waveform. A rising edge on Reset or Sync restarts the cycle.

- Inputs: Reset (trigger|gate), Sync (trigger|gate)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.02..20 Hz | 1 |  |
| Depth | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| mode | "Draw", "Sine", "Triangle", "Pulse", "Bend" | `"Draw"` |
| sync | true or false | `false` |
| division | 0..11, a sync length: 0 4 bars, 1 2 bars, 2 1 bar, 3 1/2 bar, 4 1/3 bar, 5 1/4 bar, 6 1/6 bar, 7 1/8 bar, 8 1/12 bar, 9 1/16 bar, 10 1/24 bar, 11 1/32 bar | `4` |
| phase | 0..1 | `0` |
| bend | 0..1 | `0.5` |
| curve | array of 33, 129 or 513 values -1..1, the wave that Draw plays | one sine cycle |

### fadelfo (Delayed LFO)

Modulation LFO with gate-triggered delay and smooth fade-in for expressive vibrato, tremolo and swells.

- Inputs: Gate (trigger|gate), Reset (trigger|gate)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Wave | 0..3 | 0 (Sine) | 0 Sine, 1 Saw, 2 Square, 3 Tri |
| Rate | 0.1..20 Hz | 5.2 |  |
| Delay | 0..2000 ms | 220 |  |
| Fade | 5..3000 ms | 480 |  |
| Depth | 0..1 or 0%..100% | 0.5 |  |

### mseg (MSEG)

Multistage envelope. Draw breakpoints and curvature, hold or cycle a segment while gated, then play its release.

- Inputs: Gate (gate|trigger)
- Outputs: Env (cv), End (trigger)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Time | 0.04..8 s | 1.25 |  |
| Depth | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| points | 3 to 64 points, each `[x,y]` or `[x,y,curve]`: x rises from 0 to 1, y 0..1, curve above 0 up to 5 | `[[0,0],[0.1,1,0.5],[0.33,0.4,2],[0.54,0.84],[0.73,0.53,2],[1,0]]` |
| sustain | index of a point: loop < sustain < last point | `4` |
| loop | index of a point, from 0 | `2` |
| behavior | "Sustain", "One shot", "Loop" | `"Sustain"` |
| sync | true or false | `false` |
| division | 0..11, a sync length: 0 4 bars, 1 2 bars, 2 1 bar, 3 1/2 bar, 4 1/3 bar, 5 1/4 bar, 6 1/6 bar, 7 1/8 bar, 8 1/12 bar, 9 1/16 bar, 10 1/24 bar, 11 1/32 bar | `2` |

### macro (Macros)

Four named controls. Drag each output to any number of parameters or use it to scale a modulation route.

- Inputs: none
- Outputs: A (cv), B (cv), C (cv), D (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| A | 0..1 or 0%..100% | 0.3 |  |
| B | 0..1 or 0%..100% | 0.55 |  |
| C | 0..1 or 0%..100% | 0.4 |  |
| D | 0..1 or 0%..100% | 0.27 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| names | array of 4 strings, each up to 16 characters | `["Bloom","Motion","Color","Space"]` |

### chaos (Chaos)

Lorenz attractor with two correlated control outputs.

- Inputs: none
- Outputs: X (cv), Y (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.1..12 Hz | 2.8 |  |
| Orbit | 23..48 | 29 |  |

### stochastic (Drift)

Clocked random walk, stepped uniform or smoothed chaos.

- Inputs: Clock (trigger|gate)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rate | 0.01..60 Hz | 2 |  |
| Mode | 0..2 | 1 | 0 uniform steps, 1 random walk, 2 chaos |
| Step | 0..1 | 0.25 |  |
| Smooth | 0..1 | 0.2 |  |

### hold (Sample & Hold)

Capture an input on rising edges. Glide between values.

- Inputs: Signal (audio|cv|pitch|gate|trigger|velocity), Trig (trigger|gate)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Scale | 0..1 or 0%..100% | 0.65 |  |
| Glide | 0..500 ms | 12 |  |

### slew (Slew)

Separate rise and fall times for smoothing or portamento.

- Inputs: In (cv|velocity|gate|trigger)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Rise | 0.1..2000 ms | 45 |  |
| Fall | 0.1..2000 ms | 180 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

### map (Scale & Bias)

Scale and offset any continuous stream.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Scale | -4..4 | 1 |  |
| Bias | -2..2 | 0 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| bypass | true or false | `false` |

## Sequencing

### stepseq (Step Sequencer)

Root replaces Base in relative mode. Offset adds semitones. Run enables playback or launches a phrase. Patch Event into Voice Allocator for overlapping tails.

- Inputs: Clock (trigger|gate), Reset (trigger|gate), Run (gate), Address (integer|cv), Root (pitch), Offset (cv|integer)
- Outputs: Pitch (pitch), Gate (gate), Trigger (trigger), Velocity (velocity), Accent (cv), Slide (gate), A (cv), B (cv), Index (integer), End (trigger), Event (event)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Base | 0..127 | 60 | whole numbers |
| Transpose | -48..48 st | 0 | whole numbers |
| Width | 0.01..1 or 1%..100% | 0.55 |  |
| Glide | 0..1000 ms | 85 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| direction | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| length | 1..32 | `8` |
| mode | Free, Gated, Retrigger, One-shot | `"Free"` |
| relative | true or false | `true` |
| pitch | array of up to 32 whole numbers, each -24..24 | all 0 |
| gate | array of up to 32 whole numbers, each 0..3 | all 1 |
| velocity | array of up to 32 values, each 0..1 | all 0.8 |
| accent | array of up to 32 values, each 0..1 | all 0 |
| slide | array of up to 32 whole numbers, each 0..1 | all 0 |
| chance | array of up to 32 values, each 0..1 | all 1 |
| ratchet | array of up to 32 whole numbers, each 1..8 | all 1 |
| a | array of up to 32 values, each -1..1 | all 0 |
| b | array of up to 32 values, each -1..1 | all 0 |

### cvseq (CV Sequencer)

Draw a modulation sequence. Set each transition to hold, linear or smooth. Address scans the lane by zero-based index or 0..1 CV.

- Inputs: Clock (trigger|gate), Reset (trigger|gate), Run (gate), Address (integer|cv)
- Outputs: Out (cv), Index (integer), End (trigger)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Smooth | 0..1000 ms | 0 |  |
| Gain | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| direction | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| length | 1..64 | `8` |
| bipolar | true or false | `true` |
| cv | array of up to 64 values, each -1..1 | all 0 |
| curve | array of up to 64 whole numbers, each 0..2 | all 0 |

### cartesian (Cartesian)

Two independent clocks move across a grid. Address either axis from zero, or scan with 0..1 CV. A disabled cell is silent. Skip searches along the moving axis.

- Inputs: XClock (trigger|gate), YClock (trigger|gate), XReset (trigger|gate), YReset (trigger|gate), XAddr (integer|cv), YAddr (integer|cv), Run (gate), Root (pitch), Offset (cv|integer)
- Outputs: Pitch (pitch), Gate (gate), Trigger (trigger), Velocity (velocity), A (cv), X (integer), Y (integer), Index (integer), End (trigger), Event (event)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Base | 0..127 | 60 | whole numbers |
| Transpose | -48..48 st | 0 | whole numbers |
| Width | 0.01..1 or 1%..100% | 0.55 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| direction | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| size | 4 or 8 | `4` |
| yRate | a rate name | `"1/4"` |
| yDirection | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| relative | true or false | `true` |
| pitch | array of up to 64 whole numbers, each -24..24 | all 0 |
| gate | array of up to 64 whole numbers, each 0..3 | all 1 |
| a | array of up to 64 values, each -1..1 | all 0 |

### arp (Arpeggiator)

Connect Chord Collector to Notes. The mask sets the rhythm. Chord sends simultaneous notes through Event to Voice Allocator.

- Inputs: Notes (notes), Clock (trigger|gate), Reset (trigger|gate), Run (gate)
- Outputs: Pitch (pitch), Gate (gate), Trigger (trigger), Velocity (velocity), Index (integer), End (trigger), Event (event)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Octaves | 1..4 | 1 | whole numbers |
| Repeats | 1..8 | 1 | whole numbers |
| Width | 0.01..1 or 1%..100% | 0.55 |  |
| Inherit | 0..1 or 0%..100% | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| length | 1..32 | `8` |
| order | Up, Down, Up-down, Played, Random, Chord | `"Up"` |
| latch | true or false | `false` |
| retrigger | true or false | `true` |
| mask | array of up to 32 whole numbers, each 0..1 | all 1 |

### seqswitch (Sequential Switch)

Route one socket to many or select one of several sources. Choose the wire type before patching. Gates, triggers and integers switch instantly.

- Inputs: Clock (trigger|gate), Reset (trigger|gate), Run (gate), Address (integer|cv), In1 (audio), In2 (audio), In3 (audio), In4 (audio)
- Outputs: Index (integer), End (trigger), Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Fade | 0..250 ms | 5 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| direction | Forward, Reverse, Pendulum, Random, Walk | `"Forward"` |
| count | 2..8 | `4` |
| kind | audio, stereo, cv, pitch, velocity, gate, trigger, integer, hz | `"audio"` |
| reverse | true or false | `false` |

### allocator (Voice Allocator)

Distribute a shared event stream across the rack voice slots. Released slots keep their pitch while envelopes decay. Unison follows voice settings.

- Inputs: In (event)
- Outputs: Pitch (pitch), Gate (gate), Trigger (trigger), Velocity (velocity)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| steal | Oldest, Lowest, Quietest | `"Oldest"` |

## Timing & gates

### busclock (Project Clock)

Pulse and Phase follow the selected division. Ramp tracks the bar. Position counts divisions from zero.

- Inputs: none
- Outputs: Pulse (trigger), Phase (cv), Beat (trigger), Bar (trigger), Ramp (cv), Running (gate), Reset (trigger), Position (integer)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"Bar"` |
| swing | true or false | `true` |
| loop | true or false | `false` |

### divider (Clock Divider)

Eight simultaneous clock ratios. Offset delays a pulse by a fraction of its output cycle. External multiplication estimates the incoming period.

- Inputs: Clock (trigger|gate), Reset (trigger|gate)
- Outputs: P1 (trigger), P2 (trigger), P3 (trigger), P4 (trigger), P5 (trigger), P6 (trigger), P7 (trigger), P8 (trigger)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| seq | settings object, see the table below |  |

| `seq` setting | Accepts | Default |
| --- | --- | --- |
| rate | a rate name | `"1/16"` |
| swing | true or false | `true` |
| loop | true or false | `false` |
| ratio | 8 whole numbers: positive multiplies, negative divides, magnitude 1..32 | `[4,2,1,-2,-3,-4,-8,-16]` |
| offset | 8 fractions of the output cycle, each 0 to below 1 | all 0 |

### eu (Euclidean)

Distribute pulses across a bar. Clocked in sync with transport.

- Inputs: none
- Outputs: Pulse (trigger), Gate (gate)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Steps | 1..16 | 16 | whole numbers |
| Hits | 1..16 | 9 | whole numbers |
| Shift | 0..15 | 0 | whole numbers |

### turing (Shift register)

Loop a seeded bit pattern. Change sets the chance of flipping each returned bit. Zero locks it. External Clock overrides Rate. Feed CV into a quantizer.

- Inputs: Clock (gate|trigger), Reset (gate|trigger)
- Outputs: CV (cv), Gate (gate), Step (trigger), Word (integer)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Length | 2..16 | 8 | whole numbers |
| Change | 0..1 or 0%..100% | 0.16 |  |
| Rate | 0.05..40 Hz | 4 |  |
| Range | 0..1 or 0%..100% | 0.65 |  |
| Seed | 1..65535 | 137 | whole numbers |

### dejavu (Deja Vu)

Marbles-style random loop generator. DejaVu morphs from fresh randomness (0%) to a locked repeating loop (50%) to shuffled loop permutations (100%).

- Inputs: Clock (trigger|gate), Reset (trigger|gate)
- Outputs: Pitch (pitch), Gate (gate), Velocity (velocity), CV (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| DejaVu | 0..1 or 0%..100% | 0.5 |  |
| Steps | 2..16 | 8 | whole numbers |
| Rate | 0.2..20 Hz | 4 |  |
| Spread | 0..1 or 0%..100% | 0.5 |  |
| Bias | -1..1 or -100%..100% | 0 |  |
| Gate | 0.1..1 or 10%..100% | 0.75 |  |
| Seed | 1..999 | 17 | whole numbers |

### bernoulli (Bernoulli gate)

Route each incoming gate to A or B. Chance plus CV sets the probability of A. Toggle mode uses that probability to switch sides.

- Inputs: In (gate|trigger), CV (cv|velocity)
- Outputs: A (gate), B (gate)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Chance | 0..1 or 0%..100% | 0.5 |  |
| Toggle | 0..1 | 0 | 0 off, 1 on |
| Seed | 1..65535 | 137 | whole numbers |

### burst (Burst)

Fire a roll of pulses from a single Trigger. Accel speeds up or slows down spacing, Ramp sweeps CV across the roll, and End triggers on the beat after the burst.

- Inputs: Trigger (gate|trigger), Rate (cv|velocity)
- Outputs: Pulse (trigger), Ramp (cv), End (trigger)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Count | 1..16 | 4 | whole numbers |
| Time | 15..600 ms | 80 |  |
| Accel | -1..1 or -100%..100% | 0 |  |
| Slope | -1..1 or -100%..100% | 0.5 |  |

### glitch (Glitch Controller)

Seeded coordinator for temporary correlated modulation excursions. Fires Gate, Intensity, correlated A/B CV bursts and Recover, then returns cleanly to zero.

- Inputs: Clock (trigger|gate), Trigger (trigger|gate), Reset (trigger|gate)
- Outputs: Gate (gate), Intensity (cv), A (cv), B (cv), Recover (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Density | 0..1 or 0%..100% | 0.32 |  |
| Severity | 0..1 or 0%..100% | 0.65 |  |
| Duration | 10..1000 ms | 140 |  |
| Correlation | 0..1 or 0%..100% | 0.6 |  |
| Recovery | 0..300 ms | 45 |  |
| Seed | 1..65535 | 137 | whole numbers |

| Option | Accepts | Default |
| --- | --- | --- |
| sync | true or false | `true` |
| division | 0..11, a sync length: 0 4 bars, 1 2 bars, 2 1 bar, 3 1/2 bar, 4 1/3 bar, 5 1/4 bar, 6 1/6 bar, 7 1/8 bar, 8 1/12 bar, 9 1/16 bar, 10 1/24 bar, 11 1/32 bar | `7` |

### edge (Gate Edge)

Separate rising and falling edge pulses.

- Inputs: In (trigger|gate)
- Outputs: Rise (trigger), Fall (trigger)
- Controls: none

### triggermerge (Trigger Merge)

Combine trigger pulses across lanes.

- Inputs: In (trigger)
- Outputs: Out (trigger)
- Controls: none

### cmp (Comparator)

Generate a gate when the signal exceeds the threshold.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Gate (gate)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Threshold | -1..1 | 0 |  |

### gateselect (Gate Select)

Pass Clip during sequence or scratch playback, Gen during generative playback.

- Inputs: Clip (trigger|gate), Gen (trigger|gate)
- Outputs: Out (gate)
- Unpatched: Clip 0, Gen 0
- Controls: none

## Notes & pitch

### clip (Clip)

Notes and drum triggers from the active editor.

- Inputs: none
- Outputs: Pitch (pitch), Gate (gate), Velocity (velocity), Kick (trigger), Snare (trigger), Hat (trigger)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Transpose | -24..24 st | 0 | whole numbers |

### quant (Quantizer)

Snap bipolar input to a scale. Outputs MIDI note numbers.

- Inputs: CV (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Pitch (pitch)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Root | 0..11 | 0 (C) | 0 C, 2 D, 4 E, 5 F, 7 G, 9 A, 11 B; other values by index |
| Octave | 1..6 | 2 | whole numbers |
| Scale | 0..3 | 1 (Minor) | 0 Major, 1 Minor, 2 Pent., 3 Chrom. |

### pitchselect (Pitch Select)

Pass Clip during sequence or scratch playback, Gen during generative playback.

- Inputs: Clip (pitch), Gen (pitch)
- Outputs: Out (pitch)
- Unpatched: Clip 48 (C3), Gen 48 (C3)
- Controls: none

### p2cv (Pitch to CV)

Map semitones around a center note into a bipolar voltage.

- Inputs: In (pitch)
- Outputs: Out (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Center | 0..127 | 60 | whole numbers |
| Span | 1..120 st | 24 |  |

### freq (Pitch to Hz)

Convert MIDI pitch to frequency.

- Inputs: In (pitch)
- Outputs: Hz (hz)
- Controls: none

### hzpitch (Hz to Pitch)

Convert cycles per second to a MIDI pitch.

- Inputs: Hz (hz)
- Outputs: Pitch (pitch)
- Controls: none

### event (Event Encoder)

Latch a note on each rising edge. A falling edge ends that note. Select this stream in Generate.

- Inputs: On (trigger|gate), Pitch (pitch), Vel (velocity)
- Outputs: Event (event)
- Controls: none

### eventmap (Note Transform)

Transpose, scale velocity and filter incoming notes. Controls are sampled at onset.

- Inputs: In (event)
- Outputs: Event (event)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Transpose | -36..36 st | 0 | whole numbers |
| Gain | 0..2 | 1 |  |
| Minimum | 0..1 or 0%..100% | 0 |  |

### unpack (Event Decoder)

Latch pitch and velocity from incoming events.

- Inputs: In (event)
- Outputs: On (trigger), Pitch (pitch), Vel (velocity)
- Controls: none

### chordread (Chord Reader)

Read an indexed active pitch and chord size.

- Inputs: Notes (notes)
- Outputs: Pitch (pitch), Count (integer)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Index | 1..32 | 1 | whole numbers |

## Voices

### spread (Voice Spread)

Add a symmetric lane offset. Thru carries the original shared signal.

- Inputs: In (cv)
- Outputs: Out (cv), Thru (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Amount | 0..1 or 0%..100% | 0.5 |  |

### voicecount (Voice Count)

Count the high gates. Unison lanes count separately.

- Inputs: In (gate)
- Outputs: Out (integer)
- Controls: none

### collect (Chord Collector)

Collect held pitches with velocity and start order. Unison copies share one entry.

- Inputs: In (pitch)
- Outputs: Out (notes)
- Controls: none

### stereosum (Stereo Sum)

Combine (mux) all polyphonic stereo voice lanes down to 1 shared stereo stream.

- Inputs: In (stereo)
- Outputs: Out (stereo)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| method | 0 Equal power, 1 Average, 2 Sum | `0` |

### voicesum (Voice Sum)

Mix (mux) all polyphonic mono voice lanes (including release tails) down to 1 shared audio stream. Equal power divides by sqrt(N).

- Inputs: In (audio)
- Outputs: Out (audio)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| method | 0 Equal power, 1 Average, 2 Sum | `0` |

### voiceselect (Voice Select)

Mux a single held voice by pitch, age, or fixed lane # into 1 shared output (retains input signal type).

- Inputs: In (pitch)
- Outputs: Out (pitch)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| method | 0 Highest, 1 Lowest, 2 Newest, 3 Oldest, 4 Index | `0` |
| domain | "pitch", "velocity", "gate", "trigger", "cv", "audio", the type of In and Out | `"pitch"` |
| index | 1..32, the lane that method 4 reads | `1` |

### voicereduce (Voice Reduce)

Combine per-voice CV or velocity across voices into 1 shared control stream.

- Inputs: In (cv|velocity)
- Outputs: Out (cv)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| method | 0 Mean, 1 Maximum, 2 Minimum, 3 Sum, 4 RMS | `0` |
| all | true or false; true includes released lanes | `false` |

### gatereduce (Gate Reduce)

Combine per-voice gates into 1 shared gate (Any, All, or at least N voices held).

- Inputs: In (gate)
- Outputs: Out (gate)
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| method | 0 Any, 1 All, 2 Threshold | `0` |
| index | 1..32, the lane count that method 2 requires | `1` |

## Mix & routing

### bus (Patch Bus)

Full-width horizontal rack separator with independent named lanes. Each lane sums arbitrary inputs into mono/CV and stereo outputs.

- Inputs: L1In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L1In2 (audio|stereo|cv|pitch|gate|trigger|velocity), L2In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L2In2 (audio|stereo|cv|pitch|gate|trigger|velocity)
- Outputs: L1Out (audio), L1Pair (stereo), L2Out (audio), L2Pair (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| L1Level | 0..2 | 1 |  |
| L2Level | 0..2 | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| lanes | array of 1..8 `{"name":"...","inputs":1..8}` independent summing lanes on the horizontal separator | `[{"name":"Lane A","inputs":2},{"name":"Lane B","inputs":2}]` |

### compin (Component)

Collapsible 2D component group with named input and output bus rails. Open the card to arrange and wire member modules in a 2D sub-rack.

- Inputs: L1In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L2In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L3In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L3In2 (audio|stereo|cv|pitch|gate|trigger|velocity)
- Outputs: L1Out (pitch), L1Pair (stereo), L2Out (gate), L2Pair (stereo), L3Out (audio), L3Pair (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| L1Level | 0..2 | 1 |  |
| L2Level | 0..2 | 1 |  |
| L3Level | 0..2 | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| lanes | array of 1..8 `{"name":"...","inputs":1..8,"kind":"audio"|"cv"|"pitch"|"gate"|"trigger"|"velocity"}` external-to-internal input bus lanes for a 2D component |  |

### compout (Component Out)

Output boundary rail paired with a 2D Component group. Sums internal member module outputs back to the parent rack.

- Inputs: L1In1 (audio|stereo|cv|pitch|gate|trigger|velocity), L1In2 (audio|stereo|cv|pitch|gate|trigger|velocity)
- Outputs: L1Out (audio), L1Pair (stereo)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| L1Level | 0..2 | 1 |  |

| Option | Accepts | Default |
| --- | --- | --- |
| lanes | array of 1..8 `{"name":"...","inputs":1..8,"kind":"audio"|"cv"|"pitch"|"gate"|"trigger"|"velocity"}` internal-to-external output bus lanes paired with a compin via comp | `[{"name":"Out","inputs":2}]` |

### mix (Signal mix)

Dynamic mini-mixer for up to 8 audio or control signals with faders and inline peak meters.

- Inputs: A (audio|cv|pitch|gate|trigger|velocity), B (audio|cv|pitch|gate|trigger|velocity), C (audio|cv|pitch|gate|trigger|velocity), D (audio|cv|pitch|gate|trigger|velocity), E (audio|cv|pitch|gate|trigger|velocity), F (audio|cv|pitch|gate|trigger|velocity), G (audio|cv|pitch|gate|trigger|velocity), H (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Out (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| A | 0..1 or 0%..100% | 0.5 |  |
| B | 0..1 or 0%..100% | 0.5 |  |
| C | 0..1 or 0%..100% | 0.5 |  |
| D | 0..1 or 0%..100% | 0.5 |  |
| E | 0..1 or 0%..100% | 0.5 |  |
| F | 0..1 or 0%..100% | 0.5 |  |
| G | 0..1 or 0%..100% | 0.5 |  |
| H | 0..1 or 0%..100% | 0.5 |  |

### stereo (Stereo Pair)

Pack left and right into a two-channel audio socket.

- Inputs: L (audio), R (audio)
- Outputs: Pair (stereo)
- Controls: none

### split (Stereo Split)

Separate a stereo socket into two audio cables.

- Inputs: In (stereo)
- Outputs: L (audio), R (audio)
- Controls: none

### out (Stereo tap)

Pan and scale a signal before sending it to a stereo input.

- Inputs: In (audio|cv|pitch|gate|trigger|velocity), Gain (audio|cv|pitch|gate|trigger|velocity)
- Outputs: Pair (stereo)
- Unpatched: Gain 1

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Level | 0..1 or 0%..100% | 0.67 |  |
| Pan | -1..1 | 0 | -1 left, 1 right |

### cvselect (CV Select)

Pass Clip during sequence or scratch playback, Gen during generative playback.

- Inputs: Clip (cv|velocity), Gen (cv|velocity)
- Outputs: Out (cv)
- Unpatched: Clip 1, Gen 1
- Controls: none

### unitdelay (Unit Delay)

One sample of memory. Place this on a feedback cable to choose the exact delay boundary.

- Inputs: In (audio|cv)
- Outputs: Out (audio)
- Controls: none

### notes (Patch Notes)

Document a patch with Markdown notes. Edit plain ASCII text, render formatted headings and tables, and toggle single-card or full-row width.

- Inputs: none
- Outputs: none
- Controls: none

| Option | Accepts | Default |
| --- | --- | --- |
| text | Markdown notes string up to 8192 characters |  |
| wide | true or false; true spans the full rack row | `false` |

## Analysis

### scope (Oscilloscope)

Monitor any audio, stereo, or CV stream without affecting its level. Auto-sums polyphonic voices on screen while passing Thru cleanly.

- Inputs: In (audio|stereo|cv|pitch|gate|trigger|velocity)
- Outputs: Thru (audio)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Zoom | 0.1..8 | 1 |  |

### buffer (Frame)

Capture 256 samples into a frame (auto-sums stereo and polyphonic voices). Optional - Spectrum and Bin Level also accept audio directly.

- Inputs: In (audio|stereo|cv|pitch|gate|trigger|velocity)
- Outputs: Frame (buffer)
- Controls: none

### spectrum (Spectrum)

Frequency-reassigned spectrum from audio, stereo, CV or a Frame. Polyphonic inputs are auto-summed.

- Inputs: In (audio|stereo|cv|pitch|gate|trigger|velocity), Frame (buffer)
- Outputs: Bins (spectrum)
- Controls: none

### band (Bin Level)

Extract one reassigned frequency bin as CV. Bin 1 is one FFT interval above DC.

- Inputs: In (audio|stereo|cv|pitch|gate|trigger|velocity), Bins (spectrum)
- Outputs: Level (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Bin | 1..8192 | 38 | whole numbers |

## Older exports only

The module browser hides these. They appear in older exports. Keep them when editing one, and
build new patches from the modules above.

### busin (Bus Input)

Insert, return or master audio. Out is the mono mix.

- Inputs: none
- Outputs: Out (audio), L (audio), R (audio), Pair (stereo)
- Controls: none

### sidechain (Sidechain)

Previous sample of the channel selected in Mixer. Envelope is a smoothed level.

- Inputs: none
- Outputs: Out (audio), Env (cv), Mod (cv)

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Release | 5..900 ms | 120 |  |

### stereoout (Stereo Output)

Send a stereo socket to both channels.

- Inputs: In (stereo)
- Outputs: none

| Control | Range | Default | Values |
| --- | --- | --- | --- |
| Level | 0..1 or 0%..100% | 0.65 |  |

## Rate names

A sequencer `rate` or `yRate` takes one of these names. A trailing `.` is dotted and a trailing
`T` is a triplet.

Bar, Beat, 1/1, 1/2, 1/4, 1/8, 1/16, 1/32, 1/64, 1/1., 1/1T, 1/2., 1/2T, 1/4., 1/4T, 1/8., 1/8T, 1/16., 1/16T, 1/32., 1/32T, 1/64., 1/64T

## Music names

`Swing` and `Pad` lines and the `scale` of a `Phrase` line take these names as written.

| List | Names |
| --- | --- |
| Swing feels | 16th swing, 8th swing, 32nd swing, Lilt, Broken, Push |
| Drum sounds | kick, snare, hat, openhat, tom, clap, rim, trigger |
| Drum grids | 1/4, 1/8, 1/16, 1/32, 1/4T, 1/8T, 1/16T, 1/32T |
| Scales | Major, Minor, Harmonic minor, Melodic minor, Dorian, Phrygian, Phrygian dominant, Double harmonic, Lydian, Mixolydian, Locrian, Pentatonic, Major pentatonic, Blues, Hirajoshi, In Sen, Whole tone, Diminished, Chromatic, Hijaz, Hijaz Kar, Hijaz Rast, Bayati, Rast, Saba, Sikah, Quarter-tone |

## Sample banks

`Configure <name>.sample {"bank":"<id>","version":1,"name":"<Name>"}` loads a recorded
instrument into a sampler.

| Bank id | Name | Group | Velocity layers |
| --- | --- | --- | --- |
| grand | Concert grand | Keys | 3 |
| crash_crash | Crash | Studio kit | 3 |
| hh_closed | Closed hat | Studio kit | 4 |
| hh_open | Open hat | Studio kit | 4 |
| hh_pedal | Pedal hat | Studio kit | 3 |
| kick_snon | Kick | Studio kit | 4 |
| ride_bell | Ride bell | Studio kit | 3 |
| ride_ride | Ride | Studio kit | 3 |
| Agogo_High | Agogo | Hand percussion | 3 |
| BongoH_Hit1 | High bongo | Hand percussion | 3 |
| BongoL_Hit1 | Low bongo | Hand percussion | 3 |
| Claves1_Hit | Claves | Hand percussion | 3 |
| Conga_22_HitN | Conga | Hand percussion | 3 |
| Cowbell1_Normal | Cowbell | Hand percussion | 3 |
| LShaker_Shake1D | Shaker | Hand percussion | 1 |
| Tamb1_Shake | Tambourine | Hand percussion | 1 |
| Triangle1_Hit | Triangle | Hand percussion | 2 |
| Suspended | Suspended cymbal | Orchestral | 1 |
| Woodblock | Woodblock | Orchestral | 2 |
| Concert | Concert bass drum | Orchestral | 4 |
| Timpani | Timpani | Orchestral | 3 |
| htom_center | High tom | Studio kit | 4 |
| ltom_center | Floor tom | Studio kit | 4 |
| snare_center | Snare | Studio kit | 4 |
| snare_crossstick | Cross stick | Studio kit | 4 |
| snare_rimshot | Rimshot | Studio kit | 4 |
| cp80 | Electric grand - CP80 | Keys | 4 |
| pianet | Pianet T | Keys | 2 |
| wurlitzer | Wurlitzer EP200 | Keys | 4 |
| fm | FM piano | Keys | 1 |
