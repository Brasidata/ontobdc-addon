import { Config } from '@/ontobdc/shared/adapter/config';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Where the runtime mounts the folder of a project of the server: `/storage/remote-<project id>`. */
const REMOTE_MOUNT = new RegExp(`^(/storage/remote-(${UUID}))(?:/|$)`, 'i');

/** The mount of the folder of a project of the server and the id of the project, when the path is inside one. */
export function remoteMountOf(path: string): { mount: string; project: string } | undefined {
  const match = REMOTE_MOUNT.exec(path);
  return match ? { mount: match[1], project: match[2] } : undefined;
}

/** The URL of a route of the server for the project: `/cmd/infobim/project/<id>`, `/files/<id>`, `/hashes/<id>`. */
export function serverUrl(route: string, project: string): URL {
  const url = new URL(Config.url('server.url'));
  url.pathname = `/${route}/${project}`;
  return url;
}
