import type { Session } from "../engine/model";
import { count } from "../sequencing/rhythm";
import { Icon } from "../components/Icon";
import { Visualizer, type VisualizerSource } from "../components/Visualizer";
import { Swing } from "../components/Swing";

export interface WorkspaceProps {
  session: Session;
  tab: string;
  bank: string;
  running: boolean;
  visualizer: VisualizerSource;
  mode: number;
  expanded: boolean;
  project: string;
  clock: string;
  scratch: boolean;
  pattern: string;
  patterns: string[];
  scratchTool: string;
  checkpoint: () => void;
  changeSwing: (feel: string, amount: number) => void;
}

type ActionProps = {
  cmd: string;
  label: string;
  icon?: string;
  title?: string;
  className?: string;
  hint?: string;
  helpId?: string;
};
function Action({
  cmd,
  label,
  icon,
  title = label,
  className = "ghost",
  hint,
  helpId,
}: ActionProps) {
  return (
    <button
      type="button"
      data-do={cmd}
      data-help-id={helpId}
      className={className}
      title={hint ? undefined : title}
      data-help={hint}
      aria-label={title}
    >
      {icon && <Icon name={icon} />}
      {label}
    </button>
  );
}

const helpHint = JSON.stringify({
  title: "Help and tour",
  body: "Open the guides, shortcuts and interactive workspace tour.",
  gestures: [["?", "Open Help"]],
});
const fileHelp = JSON.stringify({
  title: "Files",
  body: "Open, save or export a patch, kit, sequence or project.",
  gestures: [["Ctrl/⌘ + S", "Open Save"]],
});
const shareHelp = JSON.stringify({
  title: "Share project",
  body: "Copy a self-contained URL encoding the current project.",
});
export function Header({ tab }: Pick<WorkspaceProps, "tab">) {
  return (
    <>
      <div className="brand row">
        <svg
          viewBox="0 0 40 42"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          aria-hidden="true"
        >
          {[0, 60, 120, 180, 240, 300].map((deg) => (
            <ellipse key={deg} transform={`rotate(${deg} 20 21)`} cx="20" cy="12" rx="5.5" ry="9" />
          ))}
          <circle cx="20" cy="21" r="3" fill="currentColor" />
        </svg>
        Voltaflora
      </div>
      <nav className="middle" aria-label="Workspace views" data-help-id="workspace-tabs">
        <Action cmd="Rack" label="Rack" icon="Rack" className={tab === "Rack" ? "here" : ""} />
        <Action
          cmd="Composer"
          label="Sequence"
          icon="Composer"
          className={tab === "Composer" ? "here" : ""}
        />
      </nav>
      <div className="row">
        <Action cmd="variations" label="A/B" title="Variations" />
        <Action cmd="help" icon="help" label="" title="Help (?)" hint={helpHint} helpId="help" />
        <div className="row" data-help-id="header-files">
          <Action
            cmd="share"
            icon="link"
            label="Share"
            title="Copy project share link"
            hint={shareHelp}
          />
          <Action cmd="files" icon="folder" label="Files" className="soft" hint={fileHelp} />
        </div>
      </div>
    </>
  );
}

export function Variations({ bank }: Pick<WorkspaceProps, "bank">) {
  return (
    <div className="trackStrip">
      <small>VARIATIONS</small>
      {["A", "B"].map((x) => (
        <Action key={x} cmd={"bank:" + x} label={x} className={bank === x ? "active" : ""} />
      ))}
      <Action cmd="cloneBank" label={"Copy " + bank + " to " + (bank === "A" ? "B" : "A")} />
      <Action cmd="compare" label="Morph" />
      <Action cmd="mutate" label="Mutate" icon="Modulation" className="" />
    </div>
  );
}

function Meter({ meter }: { meter: number[] }) {
  return (
    <div className="signature" title="Time signature · BPM counts quarter notes">
      <select id="beats" aria-label="Beats per bar" defaultValue={meter[0]}>
        {Array.from({ length: 16 }, (_, i) => (
          <option key={i + 1}>{i + 1}</option>
        ))}
      </select>
      /
      <select id="unit" aria-label="Beat unit" defaultValue={meter[1]}>
        {[2, 4, 8, 16].map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
    </div>
  );
}

function ProjectName({ project }: Pick<WorkspaceProps, "project">) {
  return (
    <div className="row">
      <label
        className="inlineName"
        data-help={JSON.stringify({ title: project, body: "Click to rename the project." })}
      >
        <input
          key={project}
          id="projectName"
          aria-label="Project name"
          autoComplete="off"
          spellCheck={false}
          maxLength={96}
          defaultValue={project}
        />
        <Icon name="editName" />
      </label>
      <div className="sep" />
      <Action cmd="undo" label="" icon="undo" title="Undo" />
      <Action cmd="redo" label="" icon="redo" title="Redo" />
    </div>
  );
}
export function Transport({
  project,
  session,
  running,
  clock,
  expanded,
  checkpoint,
  changeSwing,
}: WorkspaceProps) {
  const { bpm, meter, volume } = session;
  return (
    <>
      <ProjectName project={project} />
      <div className="middle row" data-help-id="transport-play">
        <Action
          cmd="play"
          label=""
          icon={running ? "pause" : "play"}
          className="primary"
          title={running ? "Pause" : "Play"}
        />
        <Action cmd="stop" label="" icon="stop" className="" title="Stop and rewind" />
        <div className="readout" id="clock">
          {clock}
        </div>
        <input
          key={bpm}
          id="bpm"
          className="tempo"
          type="number"
          aria-label="Tempo"
          min={35}
          max={250}
          defaultValue={bpm}
        />
        <small>BPM</small>
        <Meter key={meter.join("/")} meter={meter} />
        <Swing session={session} checkpoint={checkpoint} changeSwing={changeSwing} />
        <Action
          cmd="transportMore"
          label=""
          icon="more"
          className={expanded ? "mobileOnly active" : "mobileOnly"}
          title={expanded ? "Hide transport settings" : "Project, meter, swing and volume"}
        />
      </div>
      <div className="row hide">
        <Action
          cmd="mute"
          label=""
          icon="volume"
          className={volume ? "ghost" : "active"}
          title="Mute"
        />
        <input
          key={volume}
          type="range"
          id="volume"
          aria-label="Master volume"
          defaultValue={volume * 100}
        />
        <small id="vol">{Math.round(100 * volume)}%</small>
      </div>
    </>
  );
}

const meters = [
  [
    "cpuLoad",
    "CPU",
    "Audio render load",
    "Time spent in the synth’s audio processor as a percentage of the time available to render each block. Averaged over 650 ms. At 100% playback can break up.",
  ],
  [
    "memLoad",
    "MEM",
    "JavaScript heap",
    "Approximate heap in use against the browser’s heap limit. Excludes some audio buffers. A dash means this browser does not report it.",
  ],
];
function Usage() {
  return (
    <div className="usageGroup">
      {meters.map(([id, label, title, body]) => (
        <button
          type="button"
          key={id}
          className="usage"
          data-help={JSON.stringify({ title, body })}
        >
          <span>{label}</span>
          <i />
          <output id={id}>—</output>
        </button>
      ))}
    </div>
  );
}

function playbackSource(mode: number, clip: boolean) {
  if (mode) return "AUDITION";
  return clip ? "CLIP" : "GENERATIVE";
}
function Phrases({
  session,
  pattern,
  patterns,
}: Pick<WorkspaceProps, "session" | "pattern" | "patterns">) {
  return (
    <>
      <select
        key={pattern}
        id="pattern"
        aria-label="Scratchpad phrase"
        defaultValue={patterns.includes(pattern) ? patterns.indexOf(pattern) : patterns.length}
      >
        {[...patterns, "Custom"].map((name, i) => (
          <option key={name} value={i}>
            {name}
          </option>
        ))}
      </select>
      <Action cmd="copy" label="" icon="duplicate" title="Copy first bar from sequence" />
      <Action cmd="stash" label="" icon="save" title="Store scratchpad loop" />
      <select id="stash" aria-label="Recall loop">
        <option value="">Recall loop</option>
        {Array.from({ length: session.loops?.length ?? 0 }, (_, i) => (
          <option key={i} value={i}>
            Loop {i + 1}
          </option>
        ))}
      </select>
    </>
  );
}
export function Scratchpad({
  scratch,
  mode,
  session,
  patterns,
  pattern,
  scratchTool,
  visualizer,
}: WorkspaceProps) {
  return (
    <>
      <div className="foot">
        <Action
          cmd="drawer"
          label="Scratchpad"
          icon={scratch ? "collapse" : "unfold"}
          className={scratch ? "active" : "ghost"}
          title={scratch ? "Collapse scratchpad" : "Expand scratchpad"}
        />
        <Action
          cmd="scratch"
          label=""
          className={mode ? "switch active" : "switch"}
          title="Toggle audition loop"
        />
        <small>1 BAR LOOP</small>
        <div className="grow" />
        <div className="row" data-help-id="footer-monitors">
          <Visualizer audio={visualizer} />
          <Usage />
        </div>
        {scratch ? (
          <Phrases session={session} pattern={pattern} patterns={patterns} />
        ) : (
          <small className="hide2">{playbackSource(mode, session.clip)}</small>
        )}
      </div>
      {scratch && (
        <div id="scratch" data-tool={scratchTool}>
          <div className="scratchTools">
            {["Draw", "Erase", "Velocity", "Pan"].map((tool) => (
              <button
                key={tool}
                data-do={"scratchTool:" + tool}
                aria-pressed={tool === scratchTool}
              >
                {tool}
              </button>
            ))}
          </div>
          <div className="keys">
            <div
              className="scratchRoll"
              ref={(node) => {
                if (node) node.style.minWidth = Math.max(580, count(session) * 23 + 46) + "px";
              }}
            >
              <canvas className="wide" data-roll="1" />
              <div className="cursor" />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
