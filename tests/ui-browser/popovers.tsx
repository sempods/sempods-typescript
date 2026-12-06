import { useState } from 'react';
import {
  Button,
  DateChooser,
  DialogTrigger,
  Popover,
  PopoverTrigger,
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
 * Below them, an app's own popovers around a kit Button, one in a
 * PopoverTrigger and one in a DialogTrigger (#474): React Aria marks such a
 * trigger with `aria-expanded` only, without `aria-haspopup`.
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
      <div className="flex gap-2">
        <PopoverTrigger>
          <Button variant="outline" className="h-11">
            Filter
          </Button>
          <Popover aria-label="Filter">
            <p>Only open tasks</p>
          </Popover>
        </PopoverTrigger>
        <DialogTrigger>
          <Button variant="outline" className="h-11">
            Sort
          </Button>
          <Popover aria-label="Sort">
            <p>By due date</p>
          </Popover>
        </DialogTrigger>
      </div>
    </main>
  );
}
