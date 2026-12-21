import type { Session } from "../engine/model";
import { HeaderAccountControls } from "../components/HeaderAccountControls";
import { ProjectMenu } from "../components/ProjectMenu";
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
  showPanels: boolean;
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
function Action(p: ActionProps) {
  const title = p.title ?? p.label;
  return (
    <button
      type="button"
      data-do={p.cmd}
      data-help-id={p.helpId}
      className={p.className ?? "ghost"}
      title={p.hint ? undefined : title}
      data-help={p.hint}
      aria-label={title}
    >
      {p.icon && <Icon name={p.icon} />}
      {p.label}
    </button>
  );
}

const helpHint = JSON.stringify({
  title: "Help and tour",
  body: "Open the guides, shortcuts and interactive workspace tour.",
  gestures: [["?", "Open Help"]],
});
const studioBrowserHelp = JSON.stringify({
  title: "My Studio",
  body: "Browse your auto-saved projects, version history, and saved cuts.",
  gestures: [["Ctrl/⌘ + S", "Pin Version"]],
});
const shareHelp = JSON.stringify({
  title: "Share",
  body: "Publish to get a Seedbank link or copy/download gzipped agent text.",
});
export function Header({ tab }: Pick<WorkspaceProps, "tab">) {
  return (
    <>
      <div className="brand row">
        <svg
          viewBox="0 0 40 42"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 25.8C11.2 25.3 6.3 18.8 7 9.6 11.8 10.7 14.9 14 16.2 18.6" />
          <path d="M20 25.8C28.8 25.3 33.7 18.8 33 9.6 28.2 10.7 25.1 14 23.8 18.6" />
          <path d="M20 4.5C14.3 11.4 14.7 20.2 20 25.8 25.3 20.2 25.7 11.4 20 4.5Z" />
          <path d="M6.5 33.4H13.5L16.8 29.2 23.2 37.6 26.5 33.4H33.5" stroke="#ffb884" />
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
          <Action
            cmd="files"
            icon="folder"
            label="My Studio"
            className="soft"
            hint={studioBrowserHelp}
          />
        </div>
        <HeaderAccountControls />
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
      <ProjectMenu />
      <div className="sep" />
      <Action cmd="undo" label="" icon="undo" title="Undo" />
      <Action cmd="redo" label="" icon="redo" title="Redo" />
    </div>
  );
}
function MasterVolume({ volume, showPanels }: { volume: number; showPanels: boolean }) {
  const panelsTitle = `${showPanels ? "Hide" : "Show"} Note input, Effect sends & Mixer`;
  return (
    <div className="row hide">
      <Action
        cmd="togglePanels"
        label="Panels"
        icon="layers"
        className={showPanels ? "active" : "ghost"}
        title={panelsTitle}
      />
      <div className="sep" />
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
  );
}

export function Transport({
  project,
  session,
  running,
  clock,
  expanded,
  showPanels,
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
      <MasterVolume volume={volume} showPanels={showPanels} />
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
  running,
  session,
  patterns,
  pattern,
  scratchTool,
  visualizer,
}: WorkspaceProps) {
  return (
    <>
      <div className="foot" data-help-id="footer-monitors">
        <div className="footStart row">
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
        </div>
        <div className="footCenter">
          <Visualizer audio={visualizer} running={running} bpm={session.bpm} />
        </div>
        <div className="footEnd row">
          <Usage />
          {scratch ? (
            <div className="footPhrases row">
              <Phrases session={session} pattern={pattern} patterns={patterns} />
            </div>
          ) : (
            <small className="hide2">{playbackSource(mode, session.clip)}</small>
          )}
        </div>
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
