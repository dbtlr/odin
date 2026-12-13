import { palettes } from './palette.ts';
import { themeStyles, startTheme } from './start.ts';

// The script sets the document scheme before the first paint, including on Retry.
export function ThemeHead() {
  return (
    <>
      <meta name="theme-color" content={palettes.Fjord.list} suppressHydrationWarning />
      <style>{themeStyles}</style>
      <script suppressHydrationWarning>{startTheme}</script>
    </>
  );
}
