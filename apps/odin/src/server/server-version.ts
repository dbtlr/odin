import packageJson from '../../package.json' with { type: 'json' };

/** The Odin server's version, which every Run records as in force when it starts or continues. */
export const serverVersion: string = packageJson.version;
