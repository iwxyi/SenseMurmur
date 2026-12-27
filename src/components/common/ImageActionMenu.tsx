import { useState, type KeyboardEvent } from 'react';
import { Menu, MenuItem } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';

interface ImageAction {
  label: string;
  run: () => void;
}

export default function ImageActionMenu({ position, onClose, actions = [], aiActions = [], messageActions = [] }: {
  position: { left: number; top: number };
  onClose: () => void;
  actions?: ImageAction[];
  aiActions?: ImageAction[];
  messageActions?: ImageAction[];
}) {
  const [section, setSection] = useState<'AI 操作' | '消息操作' | null>(null);
  const back = () => setSection(null);
  const entries = (section === 'AI 操作' ? aiActions : section === '消息操作' ? messageActions : actions)
    .map(({ label, run }) => (
      <MenuItem key={label} onClick={() => { onClose(); run(); }}>{label}</MenuItem>
    ));
  const submenu = (label: 'AI 操作' | '消息操作') => (
    <MenuItem aria-haspopup="menu" onClick={() => setSection(label)} onKeyDown={event => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        setSection(label);
      }
    }}>
      {label}<ChevronRightIcon fontSize="small" sx={{ ml: 'auto', mr: -0.75 }} />
    </MenuItem>
  );
  return (
    <Menu key={section ?? 'main'} open anchorReference="anchorPosition" anchorPosition={position}
      onClose={(_, reason) => section && reason === 'escapeKeyDown' ? back() : onClose()}
      slotProps={{ list: { dense: true, 'aria-label': section ?? '图片操作',
        onKeyDown: (event: KeyboardEvent<HTMLUListElement>) => {
          if (section && event.key === 'ArrowLeft') {
            event.preventDefault();
            event.stopPropagation();
            back();
          }
        },
      } }}>
      {section ? (
        <MenuItem onClick={back}><ChevronLeftIcon fontSize="small" sx={{ ml: -0.75 }} />返回</MenuItem>
      ) : aiActions.length > 0 && submenu('AI 操作')}
      {entries}
      {!section && messageActions.length > 0 && submenu('消息操作')}
    </Menu>
  );
}
