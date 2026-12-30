import { lazy, Suspense, type ComponentProps } from 'react';
import { Alert, CircularProgress, Dialog } from '@mui/material';

const ReplyBoard = lazy(() => import('./ReplyBoard').catch(() => ({
  default: function BoardLoadFailure({ close }: { close: () => void }) {
    return <Dialog open onClose={close}><Alert severity="error" onClose={close}>白板加载失败，请检查网络并刷新页面。</Alert></Dialog>;
  },
})));

export default function BoardDialog(props: ComponentProps<typeof import('./ReplyBoard').default>) {
  return <Suspense fallback={<Dialog open onClose={props.close}><CircularProgress sx={{ m: 3 }} aria-label="加载白板" /></Dialog>}>
    <ReplyBoard {...props} />
  </Suspense>;
}
