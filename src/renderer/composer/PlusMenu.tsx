import { Button, useDropdown } from '@orbit/design-system'
import { ClipboardPaste, Plus } from 'lucide-react'
import { useState } from 'react'
import dialogStyles from '../dialog.module.css'
import { MenuList } from '../MenuList'
import type { MenuItem } from '../MenuList'
import { useFilePicker } from './Attachments'
import { ADD_FOLDER, addFolderRows, type FolderMenu } from './FolderSet'
import { labelled } from './labelled'
import { useScreenshots } from './Screenshots'
import styles from './SessionComposer.module.css'
import type { PendingAttachments } from './useAttachments'

const ATTACH_FILES = 'Attach files'

export interface PlusMenuProps {
  focusBox(): void
  attachments: PendingAttachments
  /** Where the session can take extra folders (useExtraFolders): the Add folder row's. Absent: no Add folder row. */
  folders?: FolderMenu | undefined
  draftSchedule?: (() => void) | undefined
  disabled?: boolean
  /** Names the box this `+` belongs to, where another composer shares the screen (ComposerShell's `label`). */
  label?: string
}

/** Every attachment menu offers the last saved screenshot. A copied image has its own one-click shortcut. */
export function PlusMenu({ focusBox, attachments, folders, draftSchedule, disabled, label }: PlusMenuProps) {
  const picker = useFilePicker(attachments)
  const { open, setOpen, close, rootRef, triggerRef } = useDropdown()
  const [showFolders, setShowFolders] = useState(false)
  const { clipboard, last } = useScreenshots()
  const attach = (read: () => Promise<File | null>) => {
    focusBox()
    void attachments.addImage(read)
  }
  const items: MenuItem[] = [{ label: ATTACH_FILES, onSelect: picker.open }]
  if (folders) {
    items.push({
      label: ADD_FOLDER,
      disabled: folders.disabled,
      onSelect: () => {
        setShowFolders(true)
        setOpen(true)
      },
    })
  }
  items.push({ label: 'Paste last screenshot', tooltip: 'Attach the latest screenshot saved to your Desktop', onSelect: () => attach(last) })
  if (draftSchedule) items.push({
    label: 'Schedule an agent',
    tooltip: 'Add a message asking this session to draft a managed schedule',
    onSelect: draftSchedule,
  })
  const folderPage = showFolders && folders
  return (
    <>
      {clipboard && (
        <Button
          hierarchy="ghost"
          size="sm"
          iconOnly
          startIcon={<ClipboardPaste />}
          aria-label={labelled('Paste image', label)}
          title="Paste image from clipboard"
          disabled={disabled}
          onClick={() => attach(clipboard)}
        />
      )}
      <div ref={rootRef} className={dialogStyles.menuRoot}>
        <Button
          ref={triggerRef}
          hierarchy="ghost"
          size="sm"
          iconOnly
          startIcon={<Plus />}
          aria-label={labelled('Add', label)}
          title={draftSchedule ? "Add to the conversation" : folders ? "Attach files, screenshots or folders" : "Attach files or screenshots"}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            if (!open) folders?.onOpen?.()
            setShowFolders(false)
            setOpen(!open)
          }}
        />
        {/* Keyed by page, so the folder rows take focus as a menu of their own. */}
        {open && (
          <MenuList
            key={folderPage ? 'folders' : 'add'}
            label={folderPage ? ADD_FOLDER : 'Add'}
            items={folderPage ? addFolderRows(folderPage.recent, folderPage.onAdd, folderPage.onChoose) : items}
            onClose={close}
            className={styles.menu}
          />
        )}
        {picker.input}
      </div>
    </>
  )
}
