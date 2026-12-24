# The staging server

Staging runs the newest build of Preston, put there by hand.

The server is shared with other apps, and one Caddy, the edge, serves them all. Preston runs without a Caddy of its own, as `deploy/compose.proxy.yaml` describes, and the edge sends its name to it.

## Layout

- `/srv/preston`, owned by the `prestondeploy` user: `compose.yaml`, a copy of `deploy/compose.proxy.yaml`, and `.env` (mode 600) with `PRESTON_DOMAIN`, `PRESTON_PORT` and `PRESTON_IMAGE`, which each deploy writes. Preston answers on 127.0.0.1:8083 only.
- `/srv/edge`, root's: the shared Caddy. Its site for Preston:

  ```
  preston-staging.example.com {
  	encode zstd gzip
  	reverse_proxy 127.0.0.1:8083
  }
  ```

  After a change, `sudo /srv/edge/reload.sh` checks the file and reloads Caddy. Never restart the edge by hand: it takes the other apps down too.
- `/usr/local/bin/preston-deploy`: the script of that name in this folder.
- `/usr/local/bin/preston-set-mail`: turns email on, from a Postmark token on its input.
- The name is an A record to the server's address, not proxied, so the edge gets its own certificate.

## A deploy

From a checkout, with nothing published anywhere:

```
podman build --format docker -t localhost/preston:loaded --build-arg VERSION=$(git describe --tags --always) --build-arg COMMIT=$(git rev-parse --short HEAD) .
podman save localhost/preston:loaded | gzip | ssh <server> 'gunzip | sudo docker load && sudo docker tag localhost/preston:loaded preston:loaded && sudo -u prestondeploy preston-deploy'
```

It waits for Preston to answer, and puts the image before it back if it doesn't.

`sudo docker logs -f preston-preston-1` follows the log. The first start of a new server prints a one-time setup link there.

When `deploy/compose.proxy.yaml` changes, copy it to `/srv/preston/compose.yaml` again; a deploy does not.

## Signing in

There are no passwords. Without email, an admin of the server prints a one-time link, good for 15 minutes, and the person then adds a passkey:

```
sudo docker exec preston-preston-1 preston user login-link <email>
```

With email on, the sign-in page sends that link itself. To turn it on, with the token never in a command line:

```
read -rs token; printf '%s\n' "$token" | ssh <server> 'sudo preston-set-mail "Preston <preston@example.com>"'
```
