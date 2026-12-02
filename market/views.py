from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.authtoken.models import Token
from rest_framework.permissions import IsAuthenticated
from django.contrib.auth.models import User
from django.shortcuts import get_object_or_404
import copy
import logging
from datetime import datetime, timezone
from .models import Session, CustomIndicator, Folder, UserPreference, Position, Note
from .providers import registry
from .providers import index_membership
from .providers import symbol_info
from .providers import quote as quote_provider
from .providers import earnings as earnings_provider
from . import history_service
from . import history_store
from . import trendline
from . import candle_crossings
from . import sma

logger = logging.getLogger(__name__)


def serialize_session(session):
    return {
        'id': session.id,
        'name': session.name,
        'layout': session.layout,
        'notes': session.notes,
        'favorite': session.favorite,
        'portfolio': session.portfolio,
        'stage': session.stage,
        'development': session.development,
        'rating': session.rating,
        'folder': session.folder_id,
        'created_at': session.created_at.isoformat(),
        'updated_at': session.updated_at.isoformat(),
    }


def chart_symbol_name(chart):
    """Chart symbol is a {symbol, provider} dict in current layouts, a
    plain string in older ones."""
    field = chart.get('symbol')
    return field.get('symbol') if isinstance(field, dict) else field


def serialize_folder(folder):    return {
        'id': folder.id,
        'name': folder.name,
        'created_at': folder.created_at.isoformat(),
    }


def validate_folder_id(request, folder_id):
    if folder_id is None:
        return None, None
    folder = Folder.objects.filter(pk=folder_id, user=request.user).first()
    if folder is None:
        return None, Response({'error': 'Invalid folder'}, status=status.HTTP_400_BAD_REQUEST)
    return folder, None


class LoginView(APIView):
    def post(self, request):
        username = (request.data.get('username') or '').strip()
        if not username:
            return Response({'error': 'Username is required'}, status=status.HTTP_400_BAD_REQUEST)
        user, created = User.objects.get_or_create(username=username)
        if created:
            Session.objects.create(user=user, name='My Session', layout={})
        token, _ = Token.objects.get_or_create(user=user)
        return Response({'token': token.key, 'username': user.username})


class SessionListCreate(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        sessions = request.user.sessions.all()
        return Response([serialize_session(s) for s in sessions])

    def post(self, request):
        name = (request.data.get('name') or '').strip()
        if not name:
            return Response({'error': 'Name is required'}, status=status.HTTP_400_BAD_REQUEST)
        session = Session(user=request.user, name=name, layout=request.data.get('layout') or {})
        if 'folder' in request.data:
            folder, error = validate_folder_id(request, request.data.get('folder'))
            if error:
                return error
            session.folder = folder
        session.save()
        return Response(serialize_session(session), status=status.HTTP_201_CREATED)


class SessionDetail(APIView):
    permission_classes = [IsAuthenticated]

    def get_session(self, request, pk):
        return get_object_or_404(Session, pk=pk, user=request.user)

    def get(self, request, pk):
        return Response(serialize_session(self.get_session(request, pk)))

    def patch(self, request, pk):
        session = self.get_session(request, pk)
        if 'name' in request.data:
            name = (request.data.get('name') or '').strip()
            if not name:
                return Response({'error': 'Name cannot be empty'}, status=status.HTTP_400_BAD_REQUEST)
            session.name = name
        if 'layout' in request.data:
            session.layout = request.data['layout']
        if 'notes' in request.data:
            session.notes = request.data['notes']
        if 'favorite' in request.data:
            session.favorite = bool(request.data['favorite'])
        if 'portfolio' in request.data:
            session.portfolio = bool(request.data['portfolio'])
        if 'stage' in request.data:
            stage = request.data['stage']
            if stage in (None, ''):
                stage = None
            else:
                try:
                    stage = int(stage)
                except (TypeError, ValueError):
                    return Response({'error': 'Stage must be 1-4'}, status=status.HTTP_400_BAD_REQUEST)
                if stage not in (1, 2, 3, 4):
                    return Response({'error': 'Stage must be 1-4'}, status=status.HTTP_400_BAD_REQUEST)
            session.stage = stage
        if 'development' in request.data:
            development = request.data['development']
            if development in (None, ''):
                development = None
            elif development not in ('DV', 'BO', 'BZ', 'CP', 'PB'):
                return Response({'error': 'Development must be DV, BO, BZ, CP or PB'}, status=status.HTTP_400_BAD_REQUEST)
            session.development = development
        if 'rating' in request.data:
            rating = request.data['rating']
            if rating in (None, ''):
                rating = None
            elif rating not in ('A', 'B', 'C', 'D', 'E'):
                return Response({'error': 'Rating must be A, B, C, D or E'}, status=status.HTTP_400_BAD_REQUEST)
            session.rating = rating
        if 'folder' in request.data:
            folder, error = validate_folder_id(request, request.data.get('folder'))
            if error:
                return error
            session.folder = folder
        session.save()
        return Response(serialize_session(session))

    def delete(self, request, pk):
        self.get_session(request, pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class SessionClone(APIView):
    """Copy a session's layout (charts, intervals, indicators, drawings)
    into a new session. With `new_symbol`, cloned charts are re-pointed at
    that symbol — restricted to those currently using `from_symbol` when
    given — and the replaced charts' drawings are dropped (their anchors
    reference the replaced symbol's bars). The chart symbol field is a
    {symbol, provider} dict in current layouts and a plain string in
    older ones."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        session = get_object_or_404(Session, pk=pk, user=request.user)
        name = (request.data.get('name') or f'{session.name} (copy)').strip()
        layout = copy.deepcopy(session.layout)
        new_symbol = request.data.get('new_symbol')
        from_symbol = request.data.get('from_symbol')
        if new_symbol:
            try:
                _provider, meta = registry.resolve_provider(new_symbol)
            except (registry.SymbolNotSupported, KeyError) as e:
                return Response(
                    {'error': f'Cannot resolve symbol {new_symbol}: {e}'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            charts = layout.get('charts', [])
            current_symbols = sorted({chart_symbol_name(c) for c in charts})
            if from_symbol is None and len(current_symbols) > 1:
                return Response(
                    {'error': f'Charts use multiple symbols {current_symbols}; specify '
                              'from_symbol to re-point only the matching charts'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            for chart in charts:
                current = chart_symbol_name(chart)
                if from_symbol and current != from_symbol:
                    continue
                chart['symbol'] = {'symbol': new_symbol, 'provider': meta['provider']}
                chart['drawings'] = []
        clone = Session(user=request.user, name=name, layout=layout, notes=session.notes)
        if 'folder' in request.data:
            folder, error = validate_folder_id(request, request.data.get('folder'))
            if error:
                return error
            clone.folder = folder
        else:
            clone.folder = session.folder
        clone.save()
        return Response(serialize_session(clone), status=status.HTTP_201_CREATED)


class FolderListCreate(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response([serialize_folder(f) for f in request.user.folders.all()])

    def post(self, request):
        name = (request.data.get('name') or '').strip()
        if not name:
            return Response({'error': 'Name is required'}, status=status.HTTP_400_BAD_REQUEST)
        folder = Folder.objects.create(user=request.user, name=name)
        return Response(serialize_folder(folder), status=status.HTTP_201_CREATED)


class FolderDetail(APIView):
    permission_classes = [IsAuthenticated]

    def get_folder(self, request, pk):
        return get_object_or_404(Folder, pk=pk, user=request.user)

    def patch(self, request, pk):
        folder = self.get_folder(request, pk)
        name = (request.data.get('name') or '').strip()
        if not name:
            return Response({'error': 'Name cannot be empty'}, status=status.HTTP_400_BAD_REQUEST)
        folder.name = name
        folder.save()
        return Response(serialize_folder(folder))

    def delete(self, request, pk):
        self.get_folder(request, pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PreferenceView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        preference, _ = UserPreference.objects.get_or_create(user=request.user)
        return Response({
            'active_folder': preference.active_folder_id,
            'note': preference.note,
            'show_session_quotes': preference.show_session_quotes,
        })

    def patch(self, request):
        preference, _ = UserPreference.objects.get_or_create(user=request.user)
        if 'active_folder' in request.data:
            folder, error = validate_folder_id(request, request.data.get('active_folder'))
            if error:
                return error
            preference.active_folder = folder
        if 'note' in request.data:
            preference.note = request.data['note'] or ''
        if 'show_session_quotes' in request.data:
            preference.show_session_quotes = bool(request.data['show_session_quotes'])
        preference.save()
        return Response({
            'active_folder': preference.active_folder_id,
            'note': preference.note,
            'show_session_quotes': preference.show_session_quotes,
        })


def note_tags(tags):
    """String list from raw client input (strings, split on commas);
    duplicates removed, order kept."""
    if isinstance(tags, str):
        tags = tags.split(',')
    if not isinstance(tags, (list, tuple)):
        return []
    seen, result = set(), []
    for tag in tags:
        tag = str(tag).strip()
        if tag and tag.lower() not in seen:
            seen.add(tag.lower())
            result.append(tag)
    return result


def serialize_position(position):
    return {
        'id': position.id,
        'symbol': position.symbol,
        'side': position.side,
        'shares': position.shares,
        'price': position.price,
        'opened_at': position.opened_at.isoformat() if position.opened_at else None,
        'note': position.note,
        'created_at': position.created_at.isoformat(),
    }


def serialize_note(note):
    return {
        'id': note.id,
        'symbol': note.symbol,
        'pinned_at': note.pinned_at.isoformat() if note.pinned_at else None,
        'text': note.text,
        'tags': note.tags,
        'favorite': note.favorite,
        'created_at': note.created_at.isoformat(),
        'updated_at': note.updated_at.isoformat(),
    }


def parse_client_datetime(value):
    """ISO datetime string from the client; None when absent/invalid."""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def serialize_indicator(indicator):
    return {
        'id': indicator.id,
        'name': indicator.name,
        'code': indicator.code,
        'created_at': indicator.created_at.isoformat(),
        'updated_at': indicator.updated_at.isoformat(),
    }


class IndicatorListCreate(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        indicators = request.user.custom_indicators.all()
        return Response([serialize_indicator(i) for i in indicators])

    def post(self, request):
        name = (request.data.get('name') or '').strip()
        if not name:
            return Response({'error': 'Name is required'}, status=status.HTTP_400_BAD_REQUEST)
        code = request.data.get('code') or ''
        indicator = CustomIndicator.objects.create(user=request.user, name=name, code=code)
        return Response(serialize_indicator(indicator), status=status.HTTP_201_CREATED)


class IndicatorDetail(APIView):
    permission_classes = [IsAuthenticated]

    def get_indicator(self, request, pk):
        return get_object_or_404(CustomIndicator, pk=pk, user=request.user)

    def get(self, request, pk):
        return Response(serialize_indicator(self.get_indicator(request, pk)))

    def patch(self, request, pk):
        indicator = self.get_indicator(request, pk)
        if 'name' in request.data:
            name = (request.data.get('name') or '').strip()
            if not name:
                return Response({'error': 'Name cannot be empty'}, status=status.HTTP_400_BAD_REQUEST)
            indicator.name = name
        if 'code' in request.data:
            indicator.code = request.data['code']
        indicator.save()
        return Response(serialize_indicator(indicator))

    def delete(self, request, pk):
        self.get_indicator(request, pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PositionListCreate(APIView):
    """Global per-user tracked positions, rendered as chart markers on any
    chart of the same symbol."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response([serialize_position(p) for p in request.user.positions.all()])

    def post(self, request):
        symbol = (request.data.get('symbol') or '').strip()
        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            shares = float(request.data.get('shares'))
            price = float(request.data.get('price'))
        except (TypeError, ValueError):
            return Response({'error': 'Shares and price are required numbers'}, status=status.HTTP_400_BAD_REQUEST)
        position = Position.objects.create(
            user=request.user,
            symbol=symbol,
            side='sell' if request.data.get('side') == 'sell' else 'buy',
            shares=shares,
            price=price,
            opened_at=parse_client_datetime(request.data.get('opened_at')),
            note=request.data.get('note') or '',
        )
        return Response(serialize_position(position), status=status.HTTP_201_CREATED)


class PositionDetail(APIView):
    permission_classes = [IsAuthenticated]

    def get_position(self, request, pk):
        return get_object_or_404(Position, pk=pk, user=request.user)

    def patch(self, request, pk):
        position = self.get_position(request, pk)
        if 'side' in request.data:
            position.side = 'sell' if request.data['side'] == 'sell' else 'buy'
        try:
            if 'shares' in request.data:
                position.shares = float(request.data['shares'])
            if 'price' in request.data:
                position.price = float(request.data['price'])
        except (TypeError, ValueError):
            return Response({'error': 'Shares and price must be numbers'}, status=status.HTTP_400_BAD_REQUEST)
        if 'opened_at' in request.data:
            position.opened_at = parse_client_datetime(request.data['opened_at'])
        if 'note' in request.data:
            position.note = request.data['note'] or ''
        position.save()
        return Response(serialize_position(position))

    def delete(self, request, pk):
        self.get_position(request, pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class NoteListCreate(APIView):
    """Global per-user notes. A note may bind to a symbol (shown for every
    chart of that symbol) and optionally to a date/time pinned to a bar;
    symbol-less notes live only in the notes modal."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response([serialize_note(n) for n in request.user.notes.all()])

    def post(self, request):
        text = (request.data.get('text') or '').strip()
        if not text:
            return Response({'error': 'Text is required'}, status=status.HTTP_400_BAD_REQUEST)
        note = Note.objects.create(
            user=request.user,
            symbol=(request.data.get('symbol') or '').strip().upper(),
            pinned_at=parse_client_datetime(request.data.get('pinned_at')),
            text=text,
            tags=note_tags(request.data.get('tags')),
            favorite=bool(request.data.get('favorite')),
        )
        return Response(serialize_note(note), status=status.HTTP_201_CREATED)


class NoteDetail(APIView):
    permission_classes = [IsAuthenticated]

    def get_note(self, request, pk):
        return get_object_or_404(Note, pk=pk, user=request.user)

    def patch(self, request, pk):
        note = self.get_note(request, pk)
        if 'text' in request.data:
            text = (request.data['text'] or '').strip()
            if not text:
                return Response({'error': 'Text cannot be empty'}, status=status.HTTP_400_BAD_REQUEST)
            note.text = text
        if 'symbol' in request.data:
            note.symbol = (request.data['symbol'] or '').strip().upper()
        if 'pinned_at' in request.data:
            note.pinned_at = parse_client_datetime(request.data['pinned_at'])
        if 'tags' in request.data:
            note.tags = note_tags(request.data['tags'])
        if 'favorite' in request.data:
            note.favorite = bool(request.data['favorite'])
        note.save()
        return Response(serialize_note(note))

    def delete(self, request, pk):
        self.get_note(request, pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class IndexMembership(APIView):
    """Benchmark indexes containing a stock, for the Benchmark Index indicator."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            indexes = index_membership.memberships_for(symbol)
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_502_BAD_GATEWAY)
        return Response({'symbol': symbol, 'indexes': indexes})


class SymbolInfo(APIView):
    """Static fundamentals (shares outstanding, market cap) for turnover
    indicators. Provider-specific (Yahoo returns the real values; Kraken
    returns an empty dict because crypto has no share count)."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        provider_name = request.query_params.get('provider') or None
        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        try:
            info = symbol_info.info_for(symbol, _meta['provider'])
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_502_BAD_GATEWAY)
        return Response({'symbol': symbol, 'provider': _meta['provider'], **info})


class SymbolQuote(APIView):
    """Live-ish quote batch (price, day change, volume change vs the 10-day
    average, 52-week range) for the session manager's quote strips: one
    request for every distinct symbol of the current view, served from a
    short-TTL cache. Unresolvable or crypto symbols degrade to empty
    fields instead of failing the whole batch."""
    def get(self, request):
        symbols = [
            symbol
            for chunk in request.query_params.getlist('symbols')
            for symbol in chunk.split(',')
            if symbol.strip()
        ]
        if not symbols:
            return Response({'error': 'Symbols are required'}, status=status.HTTP_400_BAD_REQUEST)
        response = []
        for symbol in symbols:
            try:
                _provider, _meta = registry.resolve_provider(symbol)
            except registry.SymbolNotSupported:
                provider_name = None
                entry_quote = {}
            else:
                provider_name = _meta['provider']
                try:
                    entry_quote = quote_provider.quote_for(symbol, provider_name)
                except Exception as e:
                    logger.warning('Quote batch entry failed for %s: %s', symbol, e)
                    entry_quote = {}
            response.append({
                'symbol': symbol,
                'provider': provider_name,
                **{field: entry_quote.get(field) for field in quote_provider.QUOTE_FIELDS},
            })
        return Response(response)


class ProviderConfig(APIView):
    """Display config per provider (price decimals), for frontend formatting."""
    def get(self, request):
        return Response({'price_decimals': registry.get_price_decimals()})


class SymbolEarnings(APIView):
    """Quarterly earnings history (report date, EPS estimate/actual,
    surprise) for earnings indicators. Yahoo returns the real reports;
    Kraken returns an empty list because crypto has no earnings."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        provider_name = request.query_params.get('provider') or None
        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        try:
            earnings = earnings_provider.earnings_for(symbol, _meta['provider'])
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_502_BAD_GATEWAY)
        return Response({'symbol': symbol, 'provider': _meta['provider'], **earnings})


class TickerSearch(APIView):
    def get(self, request):
        query = request.query_params.get('q', '')
        if not query:
            return Response([])
        try:
            return Response(registry.search_all(query))
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class ProviderSymbols(APIView):
    def get(self, request):
        provider_name = request.query_params.get('provider')
        try:
            if provider_name:
                names = [provider_name]
            else:
                names = registry.get_configured_provider_names()
            catalogs = []
            for name in names:
                try:
                    catalogs.extend(registry.get_catalog(name))
                except Exception as e:
                    return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
            return Response(catalogs)
        except KeyError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


class TickerHistory(APIView):
    def get(self, request):
        symbol = request.query_params.get('symbol')
        interval = request.query_params.get('interval', '1d')
        period = request.query_params.get('range', '1mo')
        start = request.query_params.get('start')
        end = request.query_params.get('end')
        provider_name = request.query_params.get('provider') or None

        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        except KeyError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        try:
            rows = history_service.bars_for(
                provider, _meta['provider'], symbol, interval,
                period=period, start=start, end=end)
        except history_service.ProviderFetchFailed as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        if not rows:
            return Response({'error': 'No data found'}, status=status.HTTP_404_NOT_FOUND)
        return Response(rows)


class HistoryClean(APIView):
    """Delete the stored history of a symbol so it is refetched from the
    provider on the next request."""
    permission_classes = [IsAuthenticated]

    def delete(self, request):
        symbol = request.query_params.get('symbol')
        provider_name = request.query_params.get('provider') or None
        interval = request.query_params.get('interval') or None

        if not symbol:
            return Response({'error': 'Symbol is required'}, status=status.HTTP_400_BAD_REQUEST)

        deleted = history_store.delete_history(symbol, provider=provider_name, interval=interval)
        logger.info(
            'Cleaned history of %s: %s bars (provider=%s, interval=%s, user=%s)',
            symbol, deleted, provider_name, interval, request.user.username)
        return Response({
            'symbol': symbol, 'provider': provider_name,
            'interval': interval, 'deleted_bars': deleted,
        })


class TrendlineAnalysis(APIView):
    """Measure an imaginary trend line between two candles: candle count,
    anchors, slope, angle and average volume, over the same cached chart
    history /api/history/ serves."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        interval = request.query_params.get('interval', '1d')
        start = request.query_params.get('start')
        end = request.query_params.get('end')
        anchor = request.query_params.get('anchor', 'close')
        provider_name = request.query_params.get('provider') or None

        if not symbol or not start or not end:
            return Response(
                {'error': 'Symbol, start and end are required (epoch seconds)'},
                status=status.HTTP_400_BAD_REQUEST)

        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        except KeyError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        try:
            rows = history_service.bars_for(
                provider, _meta['provider'], symbol, interval,
                start=int(start) - trendline.fetch_pad(interval), end=int(end) + 1)
        except history_service.ProviderFetchFailed as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        try:
            return Response(trendline.analyze_trendline(rows, int(start), int(end), anchor))
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


class CandleCrossings(APIView):
    """Candles crossing a horizontal price line between two timestamps,
    over the same cached chart history /api/history/ serves."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        interval = request.query_params.get('interval', '1d')
        price = request.query_params.get('price')
        start = request.query_params.get('start')
        end = request.query_params.get('end')
        provider_name = request.query_params.get('provider') or None

        if not symbol or not price or not start or not end:
            return Response(
                {'error': 'Symbol, price, start and end are required (epoch seconds)'},
                status=status.HTTP_400_BAD_REQUEST)

        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        except KeyError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        try:
            rows = history_service.bars_for(
                provider, _meta['provider'], symbol, interval,
                start=int(start) - trendline.fetch_pad(interval), end=int(end) + 1)
        except history_service.ProviderFetchFailed as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        try:
            return Response(candle_crossings.crossing_candles(rows, float(price), int(start), int(end)))
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


def _sma_rows(provider, provider_name, symbol, interval, period, start, end, source):
    """SMA's warmup needs `period` candles ending at the window's first
    candle; slot-based warmup underestimates that whenever candles skip
    slots (weekends, holidays, session hours), so the fetch grows until
    it stops gaining history (the store makes repeated rounds cheap)."""
    warmup = (period - 1) * trendline.fetch_pad(interval)
    first_seen = None
    for _ in range(3):
        rows = history_service.bars_for(
            provider, provider_name, symbol, interval,
            start=int(start) - warmup, end=int(end) + 1)
        series = sma.sma_series(rows, period, start, end, source)
        defined = all(value['sma'] is not None for value in series['values'])
        oldest = rows[0]['time'] if rows else None
        if defined or oldest == first_seen:
            return series
        first_seen = oldest
        warmup *= 4
    return series


class SmaSeries(APIView):
    """SMA per candle between two timestamps over the same cached chart
    history /api/history/ serves, warmed up by the period's candles
    before the window."""
    def get(self, request):
        symbol = request.query_params.get('symbol')
        interval = request.query_params.get('interval', '1d')
        period = request.query_params.get('period')
        source = request.query_params.get('source', 'close')
        start = request.query_params.get('start')
        end = request.query_params.get('end')
        provider_name = request.query_params.get('provider') or None

        if not symbol or not period or not start or not end:
            return Response(
                {'error': 'Symbol, period, start and end are required (epoch seconds)'},
                status=status.HTTP_400_BAD_REQUEST)

        try:
            period = int(period)
        except ValueError:
            return Response({'error': 'period is a number of candles'},
                            status=status.HTTP_400_BAD_REQUEST)

        try:
            provider, _meta = registry.resolve_provider(symbol, provider_name)
        except registry.SymbolNotSupported as e:
            return Response({'error': str(e)}, status=status.HTTP_404_NOT_FOUND)
        except KeyError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        try:
            return Response(_sma_rows(
                provider, _meta['provider'], symbol, interval, period,
                int(start), int(end), source))
        except history_service.ProviderFetchFailed as e:
            return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        except ValueError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
