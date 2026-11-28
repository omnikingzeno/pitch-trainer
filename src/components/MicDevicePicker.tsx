import type { InputDevice } from '../audio/micSession';

interface Props {
  devices: InputDevice[];
  value: string;
  onChange: (deviceId: string) => void;
  disabled?: boolean;
}

/** Desktop input selector — lets users keep Bluetooth output while singing into the built-in mic. */
export function MicDevicePicker({ devices, value, onChange, disabled }: Props) {
  return (
    <label className="field">
      <span className="field-label">Microphone</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">System default</option>
        {devices
          .filter((d) => d.deviceId && d.deviceId !== 'default')
          .map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
      </select>
    </label>
  );
}
