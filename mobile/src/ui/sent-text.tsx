import { useState } from 'react';
import { Button } from './button';
import { Checkbox } from './choice';
import { Notice } from './feedback';

/**
 * A text kept on the device that was sent: whether the server registered it is known there, not on
 * the device. It is never offered as unsent: it goes back into its form only once the person checked
 * it was not registered, and it can be given up; while its request is still on the way, neither.
 * Restoring sends nothing.
 */
/** Why a kept text does not go into its form now: the form's fields are closed. */
export const RESTORE_LOCKED = 'Disponível depois que o envio deste formulário for conferido.';

export function SentTextNotice({
  details,
  waiting = false,
  locked = false,
  onRestore,
  onDiscard,
  testID,
}: {
  /** What the text is about, when the form that would take it is not open. */
  readonly details?: string;
  /** A request of its form is still on the way: nothing is decided on it until the answer arrives. */
  readonly waiting?: boolean;
  /**
   * The form's fields are closed (its command is on the way or its outcome is unknown): the text does
   * not go into it until they open.
   */
  readonly locked?: boolean;
  readonly onRestore: () => void;
  readonly onDiscard: () => void;
  readonly testID?: string;
}) {
  const [checked, setChecked] = useState(false);
  if (waiting)
    return (
      <Notice
        kind="info"
        testID={testID}
        title="Um envio deste formulário ainda não terminou."
        body={`${details ? `${details} ` : ''}Aguarde a resposta do servidor: até lá o texto guardado não pode ser restaurado nem descartado.`}
      />
    );
  return (
    <Notice
      kind="warning"
      testID={testID}
      title="Este texto guardado já foi enviado ao servidor."
      body={`${details ? `${details} ` : ''}Este dispositivo não sabe se ele foi registrado. Confira nos dados atuais antes de usá-lo: restaure só se ele não foi registrado. Restaurar não envia nada.`}
      actionLayout="stack"
      actions={
        <>
          <Checkbox
            label="Conferi: ele não foi registrado"
            checked={checked}
            onCheckedChange={setChecked}
            testID={testID && `${testID}-unregistered`}
          />
          <Button
            label="Restaurar para revisão"
            testID={testID && `${testID}-restore`}
            disabled={!checked || locked}
            disabledReason={locked ? RESTORE_LOCKED : 'Confira antes se ele não foi registrado.'}
            onPress={onRestore}
          />
          <Button
            label="Descartar texto guardado"
            variant="secondary"
            testID={testID && `${testID}-discard`}
            onPress={onDiscard}
          />
        </>
      }
    />
  );
}
