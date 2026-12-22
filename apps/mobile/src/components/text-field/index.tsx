import React, {useState} from 'react';
import {TextInput, type TextInputProps} from 'react-native';
import styles from './styles';

/**
 * Shared text input with the same focus treatment as the desktop shell
 * (stronger border, vermilion focus border and a soft focus shadow).
 */
export function TextField({
  style,
  editable = true,
  onFocus,
  onBlur,
  ...props
}: TextInputProps) {
  const [focused, setFocused] = useState(false);

  return (
    <TextInput
      {...props}
      editable={editable}
      onFocus={event => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={event => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={[
        styles.input,
        focused && editable !== false && styles.focused,
        editable === false && styles.disabled,
        style,
      ]}
    />
  );
}

export default TextField;
