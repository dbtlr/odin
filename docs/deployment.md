# Deploy Odin

Odin runs as one container on one host, behind a proxy that gives it HTTPS. This guide installs it, backs it up, updates it and rolls it back. The addresses and paths are examples.

The image is `ghcr.io/dbtlr/odin`, for `linux/amd64`. Each [release](https://github.com/dbtlr/odin/releases) has one tag, its version without a `v`, such as `ghcr.io/dbtlr/odin:0.1.0`. A published version never changes. There is no `latest` tag, so an update is always your choice.

## Before you start

You need:

- A host with Docker.
- An HTTPS proxy in front of Odin, as [Phone access](configuration.md#phone-access) describes. `https://odin.example.ts.net` stands for its address here.
- An API key for [a model provider](configuration.md#provider-menu).
- A long, random password for [the owner's login](configuration.md#the-owners-login).

## Install

1. Create the directory that holds everything Odin keeps. Odin runs as user 1000 in the container, so that user must own it:

   ```sh
   sudo install --directory --mode=0700 --owner=1000 --group=1000 /srv/odin
   ```

2. Save the [configuration file](configuration.md#the-file) as `/srv/odin/odin.config.json`, readable by user 1000. Start from [the example](../apps/odin/odin.config.example.json). It names the variable that holds the model's key and never holds the key itself.
3. Put the settings and secrets in a file that only you can read, such as `/etc/odin.env`:

   ```sh
   ODIN_ORIGIN=https://odin.example.ts.net
   ODIN_OWNER_PASSWORD=<the password>
   ODIN_MODEL_API_KEY=<the model provider's key>
   ```

   Docker reads each value as it stands, so do not put quotes around it. Add a line for every other variable that your configuration file names.

4. Create a network for Odin alone, and start it:

   ```sh
   docker network create odin
   docker run --detach --name odin --restart unless-stopped \
     --network odin --publish 127.0.0.1:3000:3000 \
     --env-file /etc/odin.env --volume /srv/odin:/data \
     --read-only --cap-drop ALL --security-opt no-new-privileges \
     ghcr.io/dbtlr/odin:0.1.0
   ```

5. Check that it works, on the host:

   ```sh
   curl http://127.0.0.1:3000/health
   ```

   The answer is `{"status":"ok","version":"0.1.0"}`. With `unavailable`, `docker logs odin` gives the reason, such as a directory that user 1000 cannot write to.

6. Point the proxy at `http://127.0.0.1:3000`, open Odin's address and log in.

Keep the port on the host's loopback address, and keep other containers off Odin's network. The port has no encryption. Whoever can reach it still needs the login or a Caller's key.

**With rootless Docker**, user 1000 in the container is not user 1000 on the host. Own the directory yourself and add `--user 0:0`, which is then your own user, without any privilege of root on the host.

## What the image sets

| Setting            | In the image             | Change it                                                                                                             |
| ------------------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `ODIN_BIND`        | `0.0.0.0`                | No need. It makes `ODIN_ORIGIN` and `ODIN_OWNER_PASSWORD` required: without either, Odin does not start and names it. |
| `ODIN_PORT`        | `3000`                   | No need. Choose the host's port with `--publish`.                                                                     |
| Working directory  | `/data`                  | No. Relative paths in the configuration file start here.                                                              |
| Configuration file | `/data/odin.config.json` | With `ODIN_CONFIG`.                                                                                                   |
| User               | 1000                     | With `--user`. That user must be able to write to `/data`.                                                            |

[Configuration](configuration.md) describes every setting. The image also has a health check that Docker shows in `docker ps`. It allows a minute for a start, because [recovery](thread-store.md#recovery-at-boot) comes first.

A [Connection](configuration.md#connections) that starts a program needs that program in the container. The image has Node and nothing else for this, so prefer a Connection over HTTP.

## Data

Everything Odin keeps is in the mounted directory:

- `odin.db`, the Thread store, with its `-wal` and `-shm` files. Every Thread, setting, Schedule, Approval, Caller and login is in it.
- `odin.db.memory`, [shared memory](memory.md) with the Markdown provider.
- `odin.db.lock`, the server's claim on the store. It is always empty.
- `odin.config.json`, your configuration file.

Never run two containers on one directory. The second one is refused until the first stops.

The directory holds your conversations and the environment file holds your keys. Protect both, and every backup of them.

## Back up

Stop Odin, copy the directory, and start it again:

```sh
docker stop odin
sudo tar --create --gzip --file /var/backups/odin-$(date +%F).tar.gz --directory /srv/odin .
docker start odin
```

Odin stops within a second. A Run in progress is cut off, and [recovery](thread-store.md#recovery-at-boot) continues or ends it at the next start.

Keep a copy on another host. The environment file is not in this backup, so keep its secrets in a password manager.

To back up without stopping, copy the store through SQLite's backup interface, never by copying `odin.db` alone, and copy `odin.db.memory` after it. [The database file](thread-store.md#the-database-file) says why.

## Restore

1. Stop Odin. Move the current directory aside, and create an empty one as in [Install](#install).
2. Unpack the backup into it:

   ```sh
   sudo tar --extract --gzip --file /var/backups/odin-2026-12-25.tar.gz --directory /srv/odin
   ```

3. Start Odin, with the version that made the backup or a newer one.

Restore the store and its `.memory` directory together, from one backup.

Try this once before you rely on it: restore into another directory, and start a second container on it with another name and port. Remove the model's key from its environment file first, so that a Schedule in the copy cannot do any work.

## Update

**Back up first.** A new version can change the store as it starts, and nothing undoes that.

1. Read the [release notes](https://github.com/dbtlr/odin/releases) of every version after yours.
2. [Back up](#back-up).
3. Fetch the new version, then replace the container:

   ```sh
   docker pull ghcr.io/dbtlr/odin:<new version>
   docker rm --force odin
   ```

   Run the command from [Install](#install), step 4, again with the new version.

4. Check `/health`. It names the version that answers.

## Roll back

If the new version has not changed the store, the old one starts on it. If it has, the old one refuses it: `/health` answers `unavailable`, and the log says that a newer version has changed the store. Then:

1. Stop and remove the container.
2. [Restore](#restore) the backup from before the update.
3. Start the old version.

What Odin recorded since that backup is lost. Keep the directory you moved aside, in case you need to look something up.
