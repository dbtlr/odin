# Release Odin

A release is a version of Odin that other hosts can run: a container image and a GitHub Release with the same version. [Deploy Odin](deployment.md) describes how to run one.

The version is the `version` in `apps/odin/package.json`. `/health` reports it, and every Run records it.

1. In a pull request, raise the version and add its section to the top of [the changelog](../CHANGELOG.md). Write it for whoever runs Odin: what is new, and first of all what they must do when they update. Use full addresses for its links, because the section becomes the release notes. Merge it.
2. Tag the merged commit on `main`, and push the tag:

   ```sh
   git tag v0.1.0 <commit>
   git push origin v0.1.0
   ```

3. The release workflow does the rest:
   1. It runs every check that CI runs.
   2. It builds the image and starts it on an empty store. `/health` must answer `ok` with the version, and the container must stop cleanly.
   3. It publishes that same image as `ghcr.io/dbtlr/odin:0.1.0`.
   4. It publishes the GitHub Release, with that section of the changelog as its notes.

The workflow publishes nothing when the tag is not `v` followed by the version in `apps/odin/package.json`, when the commit is not on `main`, when the changelog has no section for the version, or when its GitHub Release exists. It never replaces an image tag that exists. If the image was published and the Release was not, run the workflow again for the same tag: it keeps that image and publishes only the Release.

Never move a tag or publish a version twice. To correct a release, publish a new version.

The Node and pnpm versions in the `Dockerfile` are the ones in `mise.toml`. Change both together.
