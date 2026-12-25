# Release Odin

A release is a version of Odin that other hosts can run: a container image and a GitHub Release with the same version. [Deploy Odin](deployment.md) describes how to run one.

The version is the `version` in `apps/odin/package.json`. `/health` reports it, and every Run records it.

1. In a pull request, raise the version and add its section to the top of [the changelog](../CHANGELOG.md). Write it for whoever runs Odin: what is new, and first of all what they must do when they update. Merge it.
2. Tag the merged commit on `main`, and push the tag:

   ```sh
   git tag v0.1.0 <commit>
   git push origin v0.1.0
   ```

3. The release workflow does the rest. It runs every check that CI runs, builds the image, starts it on an empty store, and publishes that same image as `ghcr.io/dbtlr/odin:0.1.0`. Then it publishes the GitHub Release, with that section of the changelog as its notes.

The workflow publishes nothing when the tag is not `v` and the version in `apps/odin/package.json`, when the commit is not on `main`, when the changelog has no section for the version, or when the version is already published.

Never move a tag or publish a version twice. To correct a release, publish a new version.

The Node and pnpm versions in the `Dockerfile` are the ones in `mise.toml`. Change both together.
