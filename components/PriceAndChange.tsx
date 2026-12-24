import { shownDecimals, tiny } from '@/shared/decimals';
import { signed, tone } from './numbers';

interface Props {
  price: string;
  /** For the number of decimals of the change */
  value: number | null;
  /** In the price's units; null = only the percent are known */
  change: number | null;
  percent: number | null;
}

/** A table's price with the change below it */
export default function PriceAndChange({ price, value, change, percent }: Props) {
  return (
    <>
      {price}
      {percent !== null && (
        <small className={tone(percent)}>{change === null || value === null ? signed(percent, '%')
          : `${tiny(signed(change, '', Math.abs(value) < 10 ? shownDecimals(12, 4, [value]) : 2))} (${signed(percent, '%')})`}</small>
      )}
    </>
  );
}
