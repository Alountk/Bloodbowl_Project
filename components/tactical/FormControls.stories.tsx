import { useState } from "react";
import { Checkbox, SelectField, Switch, TextField } from "./FormControls";
import { onHud } from "./story";

export default { title: "Tactical/Form controls", decorators: [onHud] };

function Demo() {
  const [on, setOn] = useState(true);
  return (
    <div className="grid max-w-sm gap-4">
      <TextField label="Nombre del equipo" defaultValue="Reavers" hint="Visible en la clasificación." />
      <TextField label="Presupuesto" defaultValue="1.450k" error="Supera el máximo." />
      <TextField label="Buscar ligas" type="search" placeholder="Buscar ligas" />
      <SelectField label="Raza">
        <option>Humanos</option>
        <option>Orcos</option>
      </SelectField>
      <Checkbox label="Aceptar las reglas" />
      <Switch label="Partidos públicos" checked={on} onChange={setOn} />
    </div>
  );
}

export const AllControls = { render: () => <Demo /> };
