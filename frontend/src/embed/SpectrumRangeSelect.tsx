import { spectrumRanges } from "../components/spectrumPlot";

export function SpectrumRangeSelect() {
  return (
    <select className="vf-spectrum-range" data-spectrum-range aria-label="Spectrum range">
      {spectrumRanges.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
