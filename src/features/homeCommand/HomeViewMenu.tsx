import { useState } from 'react';
import { Box, IconButton, Menu, MenuItem } from '@mui/material';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import CheckIcon from '@mui/icons-material/Check';
import { useSettingsStore } from '../../stores/useSettingsStore';

export default function HomeViewMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const visible = useSettingsStore(state => state.chatAppearance.showHomeWorkbench);
  const setAppearance = useSettingsStore(state => state.setChatAppearance);
  return <>
    <IconButton aria-label="首页更多" aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={event => setAnchor(event.currentTarget)} sx={{ color: 'text.primary' }}>
      <MoreVertIcon fontSize="small" />
    </IconButton>
    <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
      <MenuItem role="menuitemcheckbox" aria-checked={visible} onClick={() => {
        setAppearance({ showHomeWorkbench: !visible });
        setAnchor(null);
      }}>
        显示工作台
        <Box sx={{ ml: 3, width: 20, display: 'flex' }}>{visible && <CheckIcon color="primary" fontSize="small" />}</Box>
      </MenuItem>
    </Menu>
  </>;
}
