/* ==========================================================================
   examples.js — sample programs
   --------------------------------------------------------------------------
   Written in canonical form, i.e. exactly what FF.genCode would produce, so
   loading one and immediately re-parsing is a no-op. Handy as a living test of
   the round-trip.
   ========================================================================== */

(function (FF) {
  'use strict';

  FF.EXAMPLES = [
    {
      id: 'sum',
      name: 'Sum of first N numbers',
      code: [
        'Start',
        '# Add up every number from 1 to n',
        'Input n',
        'Set total = 0',
        'For i = 1 to n:',
        '    Set total = total + i',
        'Output total',
        'End'
      ].join('\n')
    },

    {
      id: 'evenodd',
      name: 'Even or odd',
      code: [
        'Start',
        'Input number',
        'If number % 2 == 0:',
        '    Output "Even"',
        'Else:',
        '    Output "Odd"',
        'End'
      ].join('\n')
    },

    {
      id: 'factorial',
      name: 'Factorial (while loop)',
      code: [
        'Start',
        'Input n',
        'Set fact = 1',
        'Set i = 1',
        'While i <= n:',
        '    Set fact = fact * i',
        '    Set i = i + 1',
        'Output fact',
        'End'
      ].join('\n')
    },

    {
      id: 'grade',
      name: 'Grade bands (else-if chain)',
      code: [
        'Start',
        'Input marks',
        'If marks >= 90:',
        '    Set grade = "A"',
        'Else if marks >= 75:',
        '    Set grade = "B"',
        'Else if marks >= 60:',
        '    Set grade = "C"',
        'Else if marks >= 40:',
        '    Set grade = "D"',
        'Else:',
        '    Set grade = "F"',
        'Display grade',
        'End'
      ].join('\n')
    },

    {
      id: 'menu',
      name: 'Menu loop (do / until)',
      code: [
        'Start',
        'Set total = 0',
        'Do:',
        '    Input value',
        '    Set total = total + value',
        'Until value == 0',
        'Output total',
        'End'
      ].join('\n')
    },

    {
      id: 'search',
      name: 'Linear search (early return)',
      code: [
        'Start',
        '# Find key in a list of n items',
        'Input n',
        'Input key',
        'For i = 1 to n:',
        '    Input a[i]',
        'For i = 1 to n:',
        '    If a[i] == key:',
        '        Output "Found at position"',
        '        Return i',
        'Output "Not found"',
        'Return -1'
      ].join('\n')
    },

    {
      id: 'bubble',
      name: 'Bubble sort (nested loops)',
      code: [
        'Start',
        'Input n',
        'For i = 1 to n:',
        '    Input a[i]',
        'For i = 1 to n - 1:',
        '    For j = 1 to n - i:',
        '        If a[j] > a[j + 1]:',
        '            Set temp = a[j]',
        '            Set a[j] = a[j + 1]',
        '            Set a[j + 1] = temp',
        'For i = 1 to n:',
        '    Output a[i]',
        'End'
      ].join('\n')
    },

    {
      id: 'gcd',
      name: 'GCD (Euclid, with break)',
      code: [
        'Start',
        'Input a',
        'Input b',
        'While true:',
        '    If b == 0:',
        '        break',
        '    Set r = a % b',
        '    Set a = b',
        '    Set b = r',
        'Output a',
        'End'
      ].join('\n')
    },

    {
      id: 'symbols',
      name: 'Symbol tour (every shape)',
      /* The tour exists to show every glyph, but it is still a program, and it
         used to read four names it never wrote: `price`, `limit`, `quantity` —
         which `Input order quantity` had underscored into `order_quantity` —
         and the `order` passed to validate(), written as `order_id`. Running it
         stopped on the first of them with an honest ReferenceError, and
         exporting it gave Java an undeclared variable. The shapes are
         unchanged; the two constants are given, and each read is named the same
         thing the line that writes it is named. */
      code: [
        'Start Symbol tour',
        'Manual input order id',
        'Input quantity',
        'Set price = 20',
        'Set limit = 15',
        'Set total = price * quantity',
        'If quantity > 0:',
        '    Output "ordering"',
        '@document Specification sheet',
        '@database Customer records',
        '@direct_access Cached price table',
        '@internal_storage Row buffer',
        '@stored_data Audit log',
        '@manual_file Paper order form',
        '@preparation Set retries = 3',
        'Call validate(order_id)',
        '@manual_operation Sign the form',
        '@card Batch card',
        '@punched_tape Tape reader feed',
        '@delay Wait 2 seconds',
        '@alternate Backup route',
        '@loop_limit For attempt = 1 to 3:',
        '    @sort If price > limit:',
        '        Display "too expensive"',
        '    Else:',
        '        @multidocument Invoice copies',
        '@collate Group by region',
        '@merge Merge streams',
        '@extract Extract header',
        '@or',
        '@summing',
        '@connector A',
        '@offpage Continue on page 2',
        '# every shape above is one @symbol away',
        'End of tour'
      ].join('\n')
    }
  ];

  FF.DEFAULT_EXAMPLE = 'sum';

})(window.FF);
