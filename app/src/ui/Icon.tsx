import React from 'react';
import { useWindowDimensions } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { ionicons, type IconName } from './ionicons';

export type { IconName } from './ionicons';

interface Props {
  name: IconName;
  size: number;
  color: string;
  testID?: string;
  rotation?: number;
  allowFontScaling?: boolean;
}

/** The control supplies the accessibility label, so the drawing stays silent. */
export function Icon({ allowFontScaling = false, ...props }: Props): React.JSX.Element {
  return allowFontScaling ? <ScaledIcon {...props} /> : <IconDrawing {...props} />;
}

type DrawingProps = Omit<Props, 'allowFontScaling'>;

function ScaledIcon(props: DrawingProps): React.JSX.Element {
  const { fontScale } = useWindowDimensions();
  return <IconDrawing {...props} size={props.size * fontScale} />;
}

function IconDrawing({ name, size, color, testID, rotation }: DrawingProps): React.JSX.Element {
  return (
    <Svg
      testID={testID}
      width={size}
      height={size}
      viewBox="0 0 1000 1000"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path
        d={ionicons[name]}
        fill={color}
        transform={rotation === undefined ? undefined : `rotate(${rotation} 500 500)`}
      />
    </Svg>
  );
}
