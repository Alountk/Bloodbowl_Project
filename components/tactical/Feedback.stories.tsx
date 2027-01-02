import { useState } from "react";
import { Button } from "./Button";
import { Dialog, EmptyState, ErrorNotice, Skeleton, Toast } from "./Feedback";
import { onHud } from "./story";

export default { title: "Tactical/Feedback", decorators: [onHud] };

function DialogDemo() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Abrir diálogo</Button>
      <Dialog
        open={open}
        title="Confirmar acta"
        closeLabel="Cerrar"
        onClose={close}
        actions={
          <>
            <Button variant="ghost" onClick={close}>
              Cancelar
            </Button>
            <Button onClick={close}>Validar acta</Button>
          </>
        }
      >
        ¿Validar el resultado 2-1?
      </Dialog>
    </>
  );
}

export const Modal = { render: () => <DialogDemo /> };

export const Notices = {
  render: () => (
    <div className="grid max-w-lg gap-4">
      <Toast title="Horario confirmado">Viernes a las 21:00.</Toast>
      <ErrorNotice message="No se pudo cargar." retryLabel="Reintentar" onRetry={() => {}} />
      <EmptyState title="No hay partidos">Todavía no hay cruces.</EmptyState>
      <Skeleton label="Cargando" />
    </div>
  ),
};
