// Characters that show nothing by themselves and take no space a reader can
// see: format characters such as the zero-width space, the direction controls
// and the soft hyphen; the other default-ignorable code points, such as the
// variation selectors and the Hangul fillers; and the blank Braille pattern.
// White space is not among them: it shows as space.
export const invisible = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
