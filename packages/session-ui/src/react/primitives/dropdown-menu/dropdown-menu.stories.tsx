import { Button } from '@session-ui/react/primitives/button';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { CopyIcon, ScissorsIcon } from '../../../icons'
import { DropdownMenu } from '.';

const meta: Meta = {
  title: 'Primitives/DropdownMenu',
  parameters: { layout: 'centered' },
};

export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button variant="ghost">Open menu</Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content>
        <DropdownMenu.Item>
          <CopyIcon />
          Copy
        </DropdownMenu.Item>
        <DropdownMenu.Item>
          <ScissorsIcon />
          Cut
        </DropdownMenu.Item>
        <DropdownMenu.Item variant="destructive">Delete</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  ),
};

export const ContentWidth: Story = {
  render: () => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button variant="ghost">⋯</Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content width="content" align="end">
        <DropdownMenu.Item>Edit the queued prompt</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  ),
};
