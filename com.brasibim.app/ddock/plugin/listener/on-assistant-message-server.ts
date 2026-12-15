import { sayFromOntology } from '@/ontobdc/shared/adapter/assistant-message';
import { ContainerRepository } from '@/ontobdc/shared/adapter/container-repository';
import { eventBus, type AppEvent } from '@/ontobdc/shared/adapter/event-bus';
import { RemoteContainerRepository } from '@/ontobdc/shared/adapter/remote-container-repository';
import { isMobile } from '@/ontobdc/shared/adapter/viewport';
import type { AppEventMap } from '@/ontobdc/shared/domain/model/event';
import type { ListenerMetadata } from '@/ontobdc/shared/domain/model/listener';
import { remoteMountOf, serverUrl } from '../../adapter/remote-folder';

const MESSAGE_SENT = 'presentation.assistant.message.sent';
type MessageSent = AppEventMap[typeof MESSAGE_SENT];
const SOURCE = 'brasibim_on_assistant_message_server';

/** The project of the server whose folder is the container that is open; none when the container is not one. */
function openProject(): string | undefined {
  const folder = ContainerRepository.getInstance().get()?.folder;
  return folder ? remoteMountOf(`/storage/${folder.name}`)?.project : undefined;
}

export class OnAssistantMessageServer {
  static readonly METADATA: ListenerMetadata = {
    id: SOURCE,
    logical_component: 'brasibim',
    description: 'Gives the server a message the assistant did not understand, when the container that is open is a project of the server: the server keeps it and answers with what the assistant is to say; when it says nothing, the message was not understood.',
    // After the suggestions (1), before the answer that the message was not understood (3), which it gives itself when the server says nothing.
    fallback: 2,
    arguments: [
      {
        listen: [MESSAGE_SENT],
        valued: false,
        description: 'The person wrote a message to the assistant.',
        type: 'str',
      },
    ],
  };

  private readonly message: MessageSent | undefined;

  constructor(event: AppEvent) {
    this.message = event.payload as MessageSent | undefined;
  }

  /** A message with a text, in a project of the server. */
  static accepts(event: AppEvent): boolean {
    const message = event.payload as MessageSent | undefined;
    return message !== undefined && message.text.trim() !== '' && openProject() !== undefined;
  }

  /**
   * POSTs the message to `/assistant/<project>`. What the server says is said by the listener of the answers of the server; when it
   * says nothing for this layout, the assistant says the message was not understood. A server that refuses or fails is an error,
   * which the assistant tells.
   */
  async run(): Promise<void> {
    const project = openProject();
    if (!this.message || project === undefined) throw new Error('The message is not of a project of the server.');
    const id = crypto.randomUUID();
    eventBus.publish('presentation.assistant.thinking.started', SOURCE, { id });
    try {
      const answer = await new RemoteContainerRepository().assistant(serverUrl('assistant', project), this.message.text);
      const device = isMobile() ? 'mobile' : 'desktop';
      if (!answer.messages.some((message) => message.devices.includes(device))) {
        await sayFromOntology(SOURCE, 'presentation.assistant.message.not_understood', {}, true);
      }
    } finally {
      eventBus.publish('presentation.assistant.thinking.finished', SOURCE, { id });
    }
  }
}
