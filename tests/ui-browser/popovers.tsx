import { useState } from 'react';
import {
  DateChooser,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SuggestField,
} from '@sempods/app-ui';

const people = ['Alice', 'Bob', 'Carol'].map((name) => ({
  id: `https://pod.example/${name.toLowerCase()}#me`,
  label: name,
}));

/**
 * The kit's other popovers (`?screen=popovers`, #452): a DateChooser (the
 * kit's Popover), a Select and a SuggestField (the kit's Combobox) with
 * fixed suggestions, each closed with Escape at once on a touch screen.
 */
export function PopoversGate() {
  const [day, setDay] = useState<string | null>('2026-11-25');
  const [priority, setPriority] = useState<string>('normal');
  const [text, setText] = useState('');
  const query = text.trim().toLowerCase();
  return (
    <main className="gate-main grid gap-4">
      <h1>Pickers</h1>
      <DateChooser label="Due" value={day} onChange={setDay} />
      <Select
        aria-label="Priority"
        value={priority}
        onChange={(key) => setPriority(String(key))}
      >
        <SelectTrigger className="h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem id="high">High</SelectItem>
          <SelectItem id="normal">Normal</SelectItem>
          <SelectItem id="low">Low</SelectItem>
        </SelectContent>
      </Select>
      <SuggestField
        label="Person"
        value={text}
        onChange={setText}
        items={
          query
            ? people.filter((p) => p.label.toLowerCase().includes(query))
            : []
        }
        onSelect={(item) => setText(item.label)}
      />
    </main>
  );
}
