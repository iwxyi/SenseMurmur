import { Autocomplete, CircularProgress, TextField } from '@mui/material';
import { PauseIcon, PlayIcon } from '../../icons';
import type { adminApi } from '../../services/adminApi';
import { useVoicePreview } from '../character/useVoicePreview';

type Props = {
  provider: string;
  voices: Awaited<ReturnType<typeof adminApi.getPlatformTtsVoices>>['voices'];
  loading: boolean;
  error: string | null;
  required?: boolean;
  value: string;
  onChange: (id: string) => void;
};

export default function AdminVoicePicker({ provider, voices, loading, error, required, value, onChange }: Props) {
  const preview = useVoicePreview(provider, 'seed-tts-3.0', !loading);
  return (
    <Autocomplete
      freeSolo fullWidth loading={loading} options={voices}
      onClose={preview.stop}
      getOptionKey={option => typeof option === 'string' ? option : option.id}
      slotProps={{ listbox: { sx: {
        '& .MuiAutocomplete-option': { gap: 1, py: 0.5, pr: 1 },
        '& .voice-name': { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.875rem' },
        '& .voice-heat': { color: 'text.secondary', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', fontSize: '0.75rem' },
        '& .voice-error': { color: 'error.main', display: 'block', fontSize: '0.75rem' },
        '& button': { display: 'grid', placeItems: 'center', border: 0, borderRadius: '50%', width: 36, height: 36,
          bgcolor: 'action.hover', color: 'primary.main', cursor: 'pointer', '&:disabled': { color: 'text.disabled', cursor: 'default' } },
      } } }}
      renderOption={({ key, ...props }, option) => {
        const phase = preview.state?.voice === option.id ? preview.state.phase : undefined;
        const playing = phase === 'playing';
        return (
          <li key={key} {...props}>
            <span className="voice-name" title={option.name}>
              {option.name}
              {phase === 'error' && <span role="alert" className="voice-error">试听失败，请重试</span>}
            </span>
            {provider === 'volcengine' && <>
              <span className="voice-heat">热度 {option.heat ?? 0}</span>
              <button type="button" tabIndex={-1} disabled={!option.trialUrl}
                aria-label={(playing ? '暂停 ' : '试听 ') + option.name}
                title={option.trialUrl ? (playing ? '暂停' : '试听') : '暂无试听音频'}
                onMouseDown={event => event.preventDefault()}
                onClick={event => {
                  event.stopPropagation();
                  if (option.trialUrl && phase !== 'loading') void preview.toggle(option.id, option.trialUrl);
                }}>
                {phase === 'loading' ? <CircularProgress size={16} /> : playing ? <PauseIcon fontSize="small" /> : <PlayIcon fontSize="small" />}
              </button>
            </>}
          </li>
        );
      }}
      value={voices.find(voice => voice.id === value) || value || null}
      getOptionLabel={option => typeof option === 'string' ? option : `${option.name}（${option.id}）`}
      isOptionEqualToValue={(option, selected) => typeof selected !== 'string' && option.id === selected.id}
      onChange={(_, next) => onChange(typeof next === 'string' ? next : next?.id || '')}
      onInputChange={(_, next, reason) => { if (reason === 'input') onChange(next); }}
      renderInput={params => (
        <TextField {...params} label="默认发音人" required={required} placeholder="搜索或输入发音人 ID"
          helperText={error || (loading ? '正在读取当前平台的音色目录…' : '可搜索音色名称，或直接输入发音人 ID')}
          error={Boolean(error)} />
      )}
    />
  );
}
