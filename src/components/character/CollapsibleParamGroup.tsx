import { Box, ButtonBase, Collapse, Typography } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

interface HeaderProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
}

export function CollapsibleCardHeader({ title, open, onToggle, action }: HeaderProps) {
  return (
    <Box sx={{ position: 'relative', display: 'flex', alignItems: 'center', minHeight: 36, gap: 0.75 }}>
      <ButtonBase
        aria-expanded={open}
        onClick={onToggle}
        disableRipple
        sx={{
          flex: 1, alignSelf: 'stretch', justifyContent: 'flex-start', textAlign: 'left', position: 'static',
          // Extend the toggle across the row. The separate action sits above this hit area.
          '&::after': { content: '""', position: 'absolute', inset: 0, borderRadius: 1 },
          '&:hover::after': { bgcolor: 'action.hover' },
          '&.Mui-focusVisible::after': { outline: '2px solid', outlineColor: 'primary.main' },
        }}
      >
        <Typography component="span" variant="body2" sx={{ position: 'relative', zIndex: 1, fontWeight: 600 }}>{title}</Typography>
      </ButtonBase>
      {open && action && <Box sx={{ position: 'relative', display: 'flex' }}>{action}</Box>}
      {open
        ? <ExpandLessIcon color="action" sx={{ pointerEvents: 'none' }} />
        : <ExpandMoreIcon color="action" sx={{ pointerEvents: 'none' }} />}
    </Box>
  );
}

interface CollapsibleParamGroupProps extends HeaderProps {
  children: React.ReactNode;
  contentSx?: Record<string, unknown>;
}

export default function CollapsibleParamGroup({ children, contentSx, ...header }: CollapsibleParamGroupProps) {
  return (
    <Box>
      <CollapsibleCardHeader {...header} />
      <Collapse in={header.open}>
        <Box sx={{ pl: { xs: 1, md: 1.75 }, ml: { xs: 0.125, md: 0.25 }, borderLeft: 1, borderColor: 'divider', ...(contentSx || {}) }}>
          {children}
        </Box>
      </Collapse>
    </Box>
  );
}
