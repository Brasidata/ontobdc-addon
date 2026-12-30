import { ContainerFileRepository } from '@/ontobdc/shared/adapter/container-file-repository';
import type { ContainerOrigin, ContainerOriginProvider } from '@/ontobdc/shared/adapter/container-origin';
import { RemoteContainerRepository } from '@/ontobdc/shared/adapter/remote-container-repository';
import { serverUrl } from '../../adapter/remote-folder';

/** What the folder remembers of the files it downloaded: the hash the server stated, and the size and time of the file as it was written. */
const CACHE_PATH = 'remote-cache.json';
type Downloaded = { sha256: string; size: number; modified: number };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The files of a project of the server, brought when they are read. A file is downloaded when it is not in the folder,
 * when what the RO-Crate of the project says its hash is differs from the one it was downloaded with, or when it was
 * changed in the folder since. The metadata under a hidden directory (`.__ontobdc__`) is not in the RO-Crate, so it is
 * downloaded once for as long as the page is open.
 */
class BrasibimOrigin implements ContainerOrigin {
  private readonly local: ContainerFileRepository;
  private readonly checked = new Set<string>();
  private readonly running = new Map<string, Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly project: string,
    folder: FileSystemDirectoryHandle,
    private readonly server: RemoteContainerRepository = new RemoteContainerRepository(),
  ) {
    this.local = new ContainerFileRepository(folder);
  }

  /**
   * What the server changed is not what was brought: the metadata under a hidden directory (`.__ontobdc__`, the RO-Crate the
   * explorer reads) was downloaded once, and it is brought again when it is next read, as are the files whose hash changed.
   */
  changed(): void {
    this.checked.clear();
  }

  /** Sends the file to the server, which keeps it at the path in the folder of the project; false when it already has one there. */
  async upload(path: string, file: File): Promise<boolean> {
    const url = serverUrl('files', this.project);
    url.searchParams.set('path', path);
    return this.server.upload(url, file);
  }

  /** Renames the file or the folder at the server, in the folder it is in; false when the server has something with that name. */
  async rename(path: string, name: string): Promise<boolean> {
    const url = serverUrl('files', this.project);
    url.searchParams.set('path', path);
    url.searchParams.set('name', name);
    if (!(await this.server.rename(url))) return false;
    await this.forget(path);
    return true;
  }

  /** Removes the file, or the folder with all it holds, at the server. */
  async delete(path: string): Promise<void> {
    const url = serverUrl('files', this.project);
    url.searchParams.set('path', path);
    await this.server.remove(url);
    await this.forget(path);
  }

  /** Makes the folder at the server, in a folder that is there; false when the server has something at the path. */
  async createFolder(path: string): Promise<boolean> {
    const url = serverUrl('folders', this.project);
    url.searchParams.set('path', path);
    return this.server.createFolder(url);
  }

  /**
   * What was brought of the path, a file or the files of a folder, is not what the server has any more: it is dropped from
   * the folder and from what is remembered of it, and brought again, when it is read, at the path it has now.
   */
  private async forget(path: string): Promise<void> {
    this.changed();
    try {
      await this.local.delete(path);
    } catch (error) {
      // Nothing of it was brought: nothing to drop.
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
    }
    this.queue = this.queue.catch(() => undefined).then(async () => {
      const kept = Object.fromEntries(Object.entries(await this.read()).filter(([known]) => known !== path && !known.startsWith(`${path}/`)));
      await this.local.write(CACHE_PATH, JSON.stringify(kept), { overwrite: true });
    });
    await this.queue;
  }

  async ensure(path: string): Promise<void> {
    if (path === CACHE_PATH || this.checked.has(path)) return;
    const running = this.running.get(path) ?? this.bring(path).finally(() => this.running.delete(path));
    this.running.set(path, running);
    await running;
  }

  private async bring(path: string): Promise<void> {
    const hidden = path.split('/').some((segment) => segment.startsWith('.'));
    const hash = hidden ? undefined : await this.hashOf(path);
    if (hash === null) {
      // The RO-Crate does not know the file yet: a command that ran at the server, such as `infobim ics --create`, writes the
      // file without refreshing the crate. The server still answers the file itself when it has it, so it is brought from there;
      // it is not kept as checked, because there is no hash to tell later that the server changed it.
      await this.download(path, '');
      return;
    }

    const remembered = (await this.read())[path];
    if (hash !== undefined && remembered && remembered.sha256 === hash && (await this.unchanged(path, remembered))) {
      this.checked.add(path);
      return;
    }
    if (!(await this.download(path, hash ?? ''))) return;
    this.checked.add(path);
  }

  /** What the RO-Crate says the hash of the file is; null when the server has no hash to tell, because it has no such file. */
  private async hashOf(path: string): Promise<string | null> {
    const url = serverUrl('hashes', this.project);
    url.searchParams.set('path', path);
    const answer = await this.server.find(url);
    if (answer === null) return null;
    if (!isRecord(answer) || typeof answer.hash !== 'string') throw new Error(`The server stated no hash for ${path}.`);
    return answer.hash;
  }

  private async unchanged(path: string, remembered: Downloaded): Promise<boolean> {
    if (!(await this.local.exists(path))) return false;
    const file = await this.local.file(path);
    return file.size === remembered.size && file.lastModified === remembered.modified;
  }

  /** Downloads the file and remembers it; false when the server has no such file. */
  private async download(path: string, sha256: string): Promise<boolean> {
    const url = serverUrl('files', this.project);
    url.searchParams.set('path', path);
    const content = await this.server.download(url);
    if (content === null) return false;
    await this.local.write(path, content, { overwrite: true });
    const file = await this.local.file(path);
    await this.remember(path, { sha256, size: file.size, modified: file.lastModified });
    return true;
  }

  private async read(): Promise<Record<string, Downloaded>> {
    if (!(await this.local.exists(CACHE_PATH))) return {};
    return JSON.parse(await this.local.text(CACHE_PATH)) as Record<string, Downloaded>;
  }

  /** One write at a time: two downloads finishing together must not overwrite each other's line. */
  private remember(path: string, entry: Downloaded): Promise<unknown> {
    // What failed before was reported to whoever awaited it; it must not stop the writes that come after.
    this.queue = this.queue.catch(() => undefined).then(async () => {
      await this.local.write(CACHE_PATH, JSON.stringify({ ...(await this.read()), [path]: entry }), { overwrite: true });
    });
    return this.queue;
  }
}

/** The origin of the files of a project of the server of Brasidata. */
export const originOf: ContainerOriginProvider['originOf'] = (project, folder) => new BrasibimOrigin(project, folder);
