import { forwardRef, useContext } from 'react';
import SvgIcon, { type SvgIconProps } from '@mui/material/SvgIcon';
import { IconPackContext, type IconName } from './iconPack';

export const AppIcon = forwardRef<SVGSVGElement, SvgIconProps & { name: IconName }>(
  function AppIcon({ name, ...props }, ref) {
    const pack = useContext(IconPackContext);
    return <SvgIcon {...props} ref={ref} viewBox={pack?.viewBox}>{pack?.icons[name]}</SvgIcon>;
  },
);
