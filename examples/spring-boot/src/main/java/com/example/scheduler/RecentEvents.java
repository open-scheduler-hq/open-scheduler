package com.example.scheduler;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.SequencedSet;
import org.springframework.stereotype.Component;

/** The last 20 events the receiver accepted, newest first, for the page; a repeated delivery is listed once. */
@Component
public class RecentEvents {

    public static final int KEEP = 20;
    private static final int REMEMBERED_IDS = 1000;

    /** An accepted event, as the page lists it. */
    public record Event(String type, String bookingId, String actor, String occurredAt) {}

    private final Deque<Event> events = new ArrayDeque<>();
    private final SequencedSet<String> seen = new LinkedHashSet<>();

    /** Adds the event of the delivery {@code messageId}, unless that delivery was listed already. */
    public synchronized void add(String messageId, Event event) {
        if (!seen.add(messageId)) {
            return;
        }
        if (seen.size() > REMEMBERED_IDS) {
            seen.removeFirst();
        }
        events.addFirst(event);
        while (events.size() > KEEP) {
            events.removeLast();
        }
    }

    public synchronized List<Event> list() {
        return new ArrayList<>(events);
    }

    synchronized void clear() {
        events.clear();
        seen.clear();
    }
}
