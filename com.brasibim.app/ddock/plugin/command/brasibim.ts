import { containerOriginOf } from '@/ontobdc/shared/adapter/container-origin';
import { commandWritesToMount } from '@/ontobdc/shared/adapter/python-sync';
import { RemoteContainerRepository } from '@/ontobdc/shared/adapter/remote-container-repository';
import type { CommandRewriter, RewrittenCommand } from '@/ontobdc/shared/domain/model/command-rewriter';
import { remoteMountOf, serverUrl } from '../../adapter/remote-folder';

const JSON_FLAG = '--json';

/** A path of the runtime inside the mount of the project, as a path relative to the folder of the project, which is what the server reads. */
function relative(value: string, mount: string): string {
  if (value === mount) return '.';
  return value.startsWith(`${mount}/`) ? `.${value.slice(mount.length)}` : value;
}

/**
 * The flags of the command as the parameters of the URL: a flag alone has an empty value, and a flag followed by a value
 * takes it as it is, `true` included. A value that is a path of the runtime inside the project is written relative to it.
 */
function parameters(flags: string[], mount: string): URLSearchParams {
  const query = new URLSearchParams();
  for (let at = 0; at < flags.length; at += 1) {
    const flag = flags[at];
    if (!flag.startsWith('--')) throw new Error(`The server runs flags only: "${flag}" cannot be asked of it.`);
    if (flag === JSON_FLAG) continue;
    const next = flags[at + 1];
    if (next === undefined || next.startsWith('--')) {
      query.append(flag.slice(2), '');
    } else {
      if (next === '') throw new Error(`The server cannot be given an empty value: "${flag}" has one.`);
      query.append(flag.slice(2), relative(next, mount));
      at += 1;
    }
  }
  return query;
}

/** A command with no component, `ontobdc --help` or `ontobdc --version`, asks nothing of the project: it is not one the server runs. */
function belongsToProject(command: RewrittenCommand): boolean {
  const name = command.argv[1];
  return name !== undefined && !name.startsWith('-');
}

/** A command on the folder of a project of the server runs there: the queue of the dDock shows it as one that runs at a server. */
export const remote: CommandRewriter['remote'] = (command) => remoteMountOf(command.mount.path) !== undefined && belongsToProject(command);

/**
 * A command of a project of the server runs on the server, in the folder of the project: it is asked at
 * `/cmd/<app>/<command>/<project id>` and the answer is the answer of the command, in the `data` of the one of the server. The addons that come before this one
 * have already moved the command to the program the server runs (`infobim project …`).
 */
export const rewrite: CommandRewriter['rewrite'] = async (command: RewrittenCommand) => {
  const remote = remoteMountOf(command.mount.path);
  if (!remote || !belongsToProject(command)) return command;
  if (command.mount.cwd !== undefined && command.mount.cwd !== command.mount.path) {
    throw new Error(`The server runs a command in the folder of the project, not in "${command.mount.cwd}".`);
  }

  const [app, name, ...flags] = command.argv;
  if (!app || !name) throw new Error('The command to run on the server has no program or no command.');
  const url = serverUrl(`cmd/${app}/${name}`, remote.project);
  url.search = parameters(flags, remote.mount).toString();

  const folder = command.mount.handle;
  if (!folder) throw new Error('The folder of the project of the server is not mounted.');

  const { code, stdout } = await new RemoteContainerRepository().command(url);
  // A command that writes changed the project at the server, whatever it answered: what the folder brought from there is to be brought again.
  if (commandWritesToMount(command.argv)) containerOriginOf(folder)?.changed();
  return { ...command, answer: { code, stdout, stderr: '' } };
};
