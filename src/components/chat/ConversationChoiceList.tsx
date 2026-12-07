import { useState, type ReactNode } from 'react';
import { Box, Button, Checkbox, FormControlLabel } from '@mui/material';
import type { ConversationChoice } from '../../types/conversationChoices';

export default function ConversationChoiceList<T extends ConversationChoice>({ options, multiple = false, disabled,
  onSubmit, renderSingle }: {
  options: T[];
  multiple?: boolean;
  disabled?: boolean;
  onSubmit: (values: string[]) => void;
  renderSingle?: (option: T, choose: () => void) => ReactNode;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const vertical = Boolean(renderSingle) || options.some(({ label }) => label.length > 24 || label.includes('\n'));
  const values = options.filter(({ value }) => selected.includes(value)).map(({ value }) => value);
  return <Box sx={renderSingle ? { display: 'contents' } : {
    display: 'flex', flexDirection: { xs: 'column', sm: vertical ? 'column' : 'row' },
    flexWrap: 'wrap', gap: 0.75, alignItems: 'start', minWidth: 0,
  }}>
    {options.map((option) => {
      const choose = () => { if (!disabled) onSubmit([option.value]); };
      if (renderSingle) return renderSingle(option, choose);
      if (!multiple) return <Button key={option.value} size="small" variant="outlined" disabled={disabled}
        sx={{ textAlign: 'start', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxWidth: '100%' }}
        onClick={choose}>{option.label}</Button>;
      return <FormControlLabel key={option.value} label={option.label} sx={{ mx: 0, maxWidth: '100%' }}
        control={<Checkbox size="small" checked={values.includes(option.value)} disabled={disabled}
          onChange={(_, checked) => setSelected((current) => checked ? [...current, option.value] : current.filter((value) => value !== option.value))} />} />;
    })}
    {multiple && <Button size="small" variant="outlined" disabled={disabled || !values.length} onClick={() => onSubmit(values)}>提交所选</Button>}
  </Box>;
}
