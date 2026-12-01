/**
 * Reusable Interactive Seat Grid Renderer
 * Supports:
 *  - Optional hall layout image background with translucent dark overlay
 *  - Central aisle spacing
 *  - Gender-split zones (Male / Female / VIP / General)
 *  - Greyed-out preview mode (for students before check-in)
 *  - Highlighting the student's assigned seat with pulse animation
 *  - Click handler for Club attendee inspection, Designated seat picking, or Admin zone painting
 */
window.SeatMap = (() => {
  function render(container, {
    seats = [],
    seatsPerRow = 12,
    layoutImage = '',
    previewGreyed = false,
    highlightSeatLabel = null,
    selectedSeatId = null,
    showZones = true,
    onSeatClick = null,
  }) {
    if (!container) return;

    if (!seats.length) {
      container.innerHTML = '<div class="muted" style="text-align:center;padding:24px;">No seat map configured for this venue.</div>';
      return;
    }

    // Group seats by row_label preserving order
    const rowsMap = new Map();
    for (const s of seats) {
      if (!rowsMap.has(s.row_label)) rowsMap.set(s.row_label, []);
      rowsMap.get(s.row_label).push(s);
    }

    const aisleAfter = Math.ceil((seatsPerRow || 12) / 2);
    const wrapper = document.createElement('div');
    wrapper.className = `seat-map-wrapper${layoutImage ? ' has-bg' : ''}${previewGreyed ? ' preview-greyed' : ''}`;
    if (layoutImage) {
      wrapper.style.backgroundImage = `url('${layoutImage}')`;
    }

    const inner = document.createElement('div');
    inner.className = 'seat-map-inner';

    const stage = document.createElement('div');
    stage.className = 'stage-bar';
    stage.textContent = 'STAGE / SCREEN';
    inner.appendChild(stage);

    for (const [rowLabel, rowSeats] of rowsMap.entries()) {
      const rowEl = document.createElement('div');
      rowEl.className = 'seat-row';

      const lbl = document.createElement('div');
      lbl.className = 'row-label';
      lbl.textContent = rowLabel;
      rowEl.appendChild(lbl);

      rowSeats.sort((a, b) => a.seat_number - b.seat_number);
      const rowAisleAfter = Math.ceil(rowSeats.length / 2);

      rowSeats.forEach((seat) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const statusClass = `status-${seat.status || 'available'}`;
        const zoneClass = showZones && seat.zone ? `zone-${seat.zone}` : '';
        const isMine = highlightSeatLabel && seat.label === highlightSeatLabel;
        const isSelected = selectedSeatId && Number(seat.id) === Number(selectedSeatId);

        btn.className = `seat ${statusClass} ${zoneClass}${isMine ? ' my-seat' : ''}${isSelected ? ' my-seat' : ''}`;
        btn.textContent = seat.label;
        const ariaDesc = isMine
          ? `Your assigned seat ${seat.label}, row ${seat.row_label} seat ${seat.seat_number}`
          : seat.attendee_name
          ? `Seat ${seat.label}, occupied by ${seat.attendee_name} (${seat.roll_number})`
          : `Seat ${seat.label}, ${seat.zone || 'general'} zone, ${seat.status || 'available'}`;
        btn.setAttribute('aria-label', ariaDesc);
        btn.title = ariaDesc;

        if (onSeatClick) {
          btn.addEventListener('click', () => onSeatClick(seat, btn));
        }
        rowEl.appendChild(btn);

        if (seat.seat_number === rowAisleAfter && rowSeats.length > rowAisleAfter) {
          const aisle = document.createElement('div');
          aisle.className = 'seat-aisle';
          rowEl.appendChild(aisle);
        }
      });

      inner.appendChild(rowEl);
    }

    // Preserve horizontal/vertical scroll position across re-renders (e.g. clicking seats in wide halls)
    const existingWrapper = container.querySelector('.seat-map-wrapper');
    const prevScrollLeft = existingWrapper ? existingWrapper.scrollLeft : 0;
    const prevScrollTop = existingWrapper ? existingWrapper.scrollTop : 0;

    wrapper.appendChild(inner);
    container.innerHTML = '';
    container.appendChild(wrapper);
    wrapper.scrollLeft = prevScrollLeft;
    wrapper.scrollTop = prevScrollTop;

    // Legend
    const legend = document.createElement('div');
    legend.className = 'seat-legend';
    if (previewGreyed) {
      legend.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background:#ebe4d8"></span> Seat Assigned at Check-In</span>
        ${highlightSeatLabel ? `<span class="legend-item"><span class="legend-swatch" style="background:var(--primary);border-color:var(--border-ink)"></span> Your Seat (${highlightSeatLabel})</span>` : ''}
      `;
    } else {
      legend.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background:#ffffff"></span> Available</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#fbf0da;border-color:var(--accent)"></span> Booked</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#dff2ea;border-color:var(--mint)"></span> Checked In</span>
        <span class="legend-item"><span class="legend-swatch" style="background:#e8e0d2;opacity:0.6"></span> Disabled</span>
        ${showZones ? `
          <span class="legend-item"><span class="legend-swatch" style="background:#ffffff;border-color:var(--male-zone)"></span> Male Zone</span>
          <span class="legend-item"><span class="legend-swatch" style="background:#ffffff;border-color:var(--female-zone)"></span> Female Zone</span>
          <span class="legend-item"><span class="legend-swatch" style="background:#ffffff;border-color:var(--vip-zone)"></span> VIP</span>
          <span class="legend-item"><span class="legend-swatch" style="background:#f3e8ff;border-color:var(--faculty-zone)"></span> Faculty</span>
        ` : ''}
      `;
    }
    container.appendChild(legend);
  }

  return { render };
})();
