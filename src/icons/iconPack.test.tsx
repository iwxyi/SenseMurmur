import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { AppIcon, PhoneIcon } from './index';
import { IconPackContext, loadIconPack } from './iconPack';

it('renders the same actions with the selected geometry and MUI props', async () => {
  const lucide = await loadIconPack('lucide');
  const phosphor = await loadIconPack('phosphor');
  expect(Object.keys(phosphor.icons).sort()).toEqual(Object.keys(lucide.icons).sort());
  for (const pack of [lucide, phosphor]) {
    const markup = renderToStaticMarkup(
      <IconPackContext.Provider value={pack}>
        <PhoneIcon fontSize="small" color="primary" titleAccess="打电话" />
      </IconPackContext.Provider>,
    );
    expect(markup).toContain('MuiSvgIcon-fontSizeSmall');
    expect(markup).toContain('MuiSvgIcon-colorPrimary');
    expect(markup).toContain('<title>打电话</title>');
    expect(markup).toContain('<path');
    expect(markup).toContain(pack === lucide ? 'viewBox="0 0 24 24"' : 'viewBox="0 0 256 256"');
    const star = (filled: boolean) => renderToStaticMarkup(
      <IconPackContext.Provider value={pack}>
        <AppIcon name={filled ? 'star-filled' : 'star'} />
      </IconPackContext.Provider>,
    );
    expect(star(true)).not.toEqual(star(false));
  }
});
